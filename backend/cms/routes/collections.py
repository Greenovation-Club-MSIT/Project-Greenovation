import json
import re
import secrets
import time
import urllib.request
from datetime import datetime, timedelta

from pathlib import Path

from flask import Blueprint, request
from pymongo.errors import DuplicateKeyError

from ..config import FRONTEND_DIR, VALID_COLLECTIONS
from ..db import (
    event_submissions_col,
    form_destinations_col,
    form_ip_locks_col,
    poll_tallies_col,
    read_data_file,
    settings_col,
    submission_logs_col,
    submissions_col,
    track_repo_file_change,
    write_data_file,
)
from ..deploy import (
    get_cloudinary_enabled,
    get_deployment_target,
    read_collection_for_request,
    set_pending_changes,
    start_publish_job,
)
from ..form_auth import (
    get_submission_token_from_request,
    has_ip_submitted,
    is_suspicious_user_agent,
    validate_form_session,
)
from ..security import check_rate_limit, error_response, get_client_ip, get_current_user, json_response, utc_now
from ..sheets import append_submission_to_google_sheet, get_sheets_integration_status, is_google_sheet_url
from ..vpn_check import check_vpn_or_proxy, evaluate_timezone_mismatch, lookup_ip_geo, run_strict_submission_audit

collections_bp = Blueprint("collections", __name__)

VALID_FORM_FIELD_TYPES = {"text", "email", "tel", "textarea", "select", "radio", "checkbox", "poll"}


def _sanitize_form_fields(raw_fields) -> list[dict]:
    if not isinstance(raw_fields, list):
        return []
    cleaned = []
    for idx, f in enumerate(raw_fields[:40]):
        if not isinstance(f, dict):
            continue
        label = str(f.get("label") or "").strip()[:140]
        if not label:
            continue
        ftype = str(f.get("type") or "text").strip().lower()
        if ftype not in VALID_FORM_FIELD_TYPES:
            ftype = "text"
        fid = re.sub(r"[^a-zA-Z0-9_-]", "_", str(f.get("id") or f"q_{idx + 1}"))[:48] or f"q_{idx + 1}"
        raw_opts = f.get("options") or []
        if isinstance(raw_opts, str):
            raw_opts = [o.strip() for o in raw_opts.split(",") if o.strip()]
        opts = [str(o).strip()[:100] for o in raw_opts if str(o).strip()][:500]
        raw_opt_imgs = f.get("optionImages") if isinstance(f.get("optionImages"), dict) else {}
        opt_imgs = {
            str(k).strip()[:100]: str(v).strip()[:400]
            for k, v in raw_opt_imgs.items()
            if str(k).strip() and str(v).strip()
        }
        raw_max = f.get("maxSelections")
        exact_sel = bool(f.get("exactSelections", False))
        if isinstance(raw_max, str) and re.match(r"^\d+\.0+$", raw_max.strip()):
            exact_sel = True
        max_sel: int | None = None
        if ftype in ("radio", "poll"):
            if raw_max not in (None, "", 0, "0"):
                try:
                    max_sel = max(1, min(500, int(float(raw_max))))
                except (TypeError, ValueError):
                    max_sel = 1
            elif bool(f.get("allowMultiple", False)):
                max_sel = len(opts) if opts else 500
            else:
                max_sel = 1
        elif ftype == "checkbox":
            if raw_max not in (None, "", 0, "0"):
                try:
                    max_sel = max(1, min(500, int(float(raw_max))))
                except (TypeError, ValueError):
                    max_sel = None
        allow_multiple = (max_sel is None and ftype == "checkbox") or (max_sel is not None and max_sel > 1)
        cleaned.append(
            {
                "id": fid,
                "label": label,
                "type": ftype,
                "required": bool(f.get("required", False)),
                "allowMultiple": allow_multiple,
                "maxSelections": max_sel,
                "exactSelections": bool(exact_sel and max_sel is not None),
                "placeholder": str(f.get("placeholder") or "")[:140],
                "image": str(f.get("image") or "").strip()[:400],
                "options": opts,
                "optionImages": opt_imgs,
            }
        )
    return cleaned


def _save_form_destination(scope: str, url: str) -> None:
    clean = str(url or "").strip()[:400]
    if clean:
        form_destinations_col.update_one({"_id": scope}, {"$set": {"url": clean}}, upsert=True)
    else:
        form_destinations_col.delete_one({"_id": scope})


def _get_form_destination(scope: str) -> str:
    doc = form_destinations_col.find_one({"_id": scope})
    return str((doc or {}).get("url") or "").strip()


def _sanitize_form_config(raw_cfg: dict | None, fallback_heading: str = "REGISTRATION FORM") -> dict:
    cfg = raw_cfg if isinstance(raw_cfg, dict) else {}
    return {
        "heading": str(cfg.get("heading") or fallback_heading)[:120],
        "notice": str(cfg.get("notice") or "")[:600],
        "registerButtonLabel": str(cfg.get("registerButtonLabel") or "")[:80],
        "submitButtonLabel": str(cfg.get("submitButtonLabel") or "")[:80],
        "oneSubmissionPerIp": bool(cfg.get("oneSubmissionPerIp", False)),
        "blockVpn": bool(cfg.get("blockVpn", False)),
        "showResultsAfterEnd": bool(cfg.get("showResultsAfterEnd", False)),
        "resultsPublished": bool(cfg.get("resultsPublished", False)),
        "formFields": _sanitize_form_fields(cfg.get("formFields")),
    }


def _validate_answers_against_fields(clean_answers: dict, form_fields: list[dict]) -> str | None:
    if not isinstance(form_fields, list):
        return None
    for f in form_fields:
        if not isinstance(f, dict):
            continue
        label = str(f.get("label") or "").strip()
        if not label:
            continue
        ftype = str(f.get("type") or "text").strip().lower()
        required = bool(f.get("required", False))
        opts = [str(o) for o in (f.get("options") or []) if str(o).strip()]
        max_sel = f.get("maxSelections")
        val = clean_answers.get(label)

        if ftype in ("radio", "checkbox", "poll"):
            if isinstance(val, list):
                selected = list(dict.fromkeys(str(item).strip() for item in val if str(item).strip()))
                clean_answers[label] = selected
            else:
                sval = str(val or "").strip()
                selected = [sval] if sval else []

            if required and not selected:
                return f'Please complete "{label}".'
            if opts:
                for item in selected:
                    if item not in opts:
                        return f'Invalid option selected for "{label}".'

            cap: int | None = None
            if isinstance(max_sel, int) and max_sel > 0:
                cap = max_sel
            elif ftype in ("radio", "poll") and not f.get("allowMultiple"):
                cap = 1
            if bool(f.get("exactSelections", False)) and cap is not None:
                if len(selected) != cap:
                    return f'"{label}" requires selecting exactly {cap} option(s).'
            elif cap is not None and len(selected) > cap:
                return f'"{label}" allows selecting at most {cap} option(s).'
        elif ftype == "select":
            sval = ", ".join(val) if isinstance(val, list) else str(val or "").strip()
            if required and not sval:
                return f'Please complete "{label}".'
            if sval and opts and sval not in opts:
                return f'Invalid option selected for "{label}".'
        else:
            sval = ", ".join(val) if isinstance(val, list) else str(val or "").strip()
            if required and not sval:
                return f'Please complete "{label}".'
    return None


def _clean_answers_dict(raw_answers: dict) -> dict:
    clean_answers = {}
    for k, v in list(raw_answers.items())[:50]:
        key = str(k).strip()[:120]
        if not key:
            continue
        if isinstance(v, list):
            clean_answers[key] = [str(item).strip()[:200] for item in v[:500]]
        else:
            clean_answers[key] = str(v or "").strip()[:2000]
    return clean_answers


def _resolve_request_geo(client_ip: str, raw_tz: str | None = None) -> tuple[str, str, str]:
    geo = lookup_ip_geo(client_ip, request.headers)
    country = str(geo.get("country") or "Unknown").strip() or "Unknown"
    location = str(geo.get("location") or "").strip()
    ip_timezone = str(geo.get("ipTimezone") or "").strip()
    if not location or location == "Unknown":
        tz = str(raw_tz or "").strip()
        if tz:
            location = tz[:120]
        elif country != "Unknown":
            location = country
        else:
            location = "Unknown"
    return location[:160], country[:80], ip_timezone[:120]


def _record_external_choice_tallies(scope: str, clean_answers: dict, form_fields: list[dict] | None) -> None:
    choice_labels = {
        str(f.get("label") or "").strip()
        for f in (form_fields or [])
        if isinstance(f, dict) and str(f.get("type") or "").strip().lower() in ("poll", "radio", "checkbox", "select")
    }
    for label, val in clean_answers.items():
        if choice_labels and label not in choice_labels:
            continue
        selected = val if isinstance(val, list) else ([val] if val not in (None, "") else [])
        for item in selected:
            opt = str(item).strip()
            if not opt:
                continue
            poll_tallies_col.update_one(
                {"scope": scope, "label": label, "option": opt},
                {"$inc": {"count": 1}},
                upsert=True,
            )


def _record_form_submission(
    answers: dict,
    destination_url: str,
    ordered_headers: list[str],
    mongo_col,
    scope: str = "recruitment",
    source: str | None = None,
    browser: str | None = None,
    timezone_str: str | None = None,
    extra_doc: dict | None = None,
    form_fields: list[dict] | None = None,
) -> tuple[int, dict]:
    clean_answers = _clean_answers_dict(answers)
    if not clean_answers:
        return 400, {"error": "Form answers are required."}

    submitted_at = utc_now().isoformat()
    client_ip = get_client_ip()
    client_browser = str(browser or request.headers.get("User-Agent") or "Unknown").strip()[:250]
    client_location, client_country, ip_timezone = _resolve_request_geo(client_ip, timezone_str)
    tz_review = evaluate_timezone_mismatch(timezone_str, ip_timezone, client_country)
    tz_meta = {
        "browserTimezone": tz_review["browserTimezone"],
        "ipTimezone": tz_review["ipTimezone"],
        "timezoneMismatch": tz_review["timezoneMismatch"],
        "reviewFlag": tz_review["reviewFlag"],
        "reviewReason": tz_review["reviewReason"],
    }
    origin_source = str(
        source or request.headers.get("Referer") or request.headers.get("Origin") or "direct"
    ).strip()[:300]
    dest = str(destination_url or "").strip()

    fallback_err = None
    if dest:
        try:
            if is_google_sheet_url(dest):
                sheet_res = append_submission_to_google_sheet(
                    dest,
                    clean_answers,
                    submitted_at,
                    ordered_headers=ordered_headers,
                    metadata={
                        "ip": client_ip,
                        "country": client_country,
                        "location": client_location,
                        "browser": client_browser,
                        "source": origin_source,
                    },
                )
                storage_name = sheet_res.get("target", "google_sheets")
                _record_external_choice_tallies(scope, clean_answers, form_fields)
                submission_logs_col.insert_one(
                    {
                        "id": f"log_{int(time.time() * 1000)}_{secrets.token_hex(3)}",
                        "scope": scope,
                        "submittedAt": submitted_at,
                        "ip": client_ip,
                        "country": client_country,
                        "location": client_location,
                        "browser": client_browser,
                        "source": origin_source,
                        "storage": storage_name,
                        **tz_meta,
                        **(extra_doc or {}),
                    }
                )
                return 201, {
                    "success": True,
                    "storage": storage_name,
                    "message": "Submitted directly to Google Sheets.",
                    "submittedAt": submitted_at,
                }
            req = urllib.request.Request(
                dest,
                data=json.dumps(
                    {
                        "submittedAt": submitted_at,
                        "ip": client_ip,
                        "country": client_country,
                        "location": client_location,
                        "browser": client_browser,
                        "source": origin_source,
                        "answers": clean_answers,
                        **(extra_doc or {}),
                    }
                ).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                if resp.status >= 400:
                    raise RuntimeError(f"Webhook returned HTTP {resp.status}")
            _record_external_choice_tallies(scope, clean_answers, form_fields)
            submission_logs_col.insert_one(
                {
                    "id": f"log_{int(time.time() * 1000)}_{secrets.token_hex(3)}",
                    "scope": scope,
                    "submittedAt": submitted_at,
                    "ip": client_ip,
                    "country": client_country,
                    "location": client_location,
                    "browser": client_browser,
                    "source": origin_source,
                    "storage": "webhook",
                    **tz_meta,
                    **(extra_doc or {}),
                }
            )
            return 201, {
                "success": True,
                "storage": "webhook",
                "message": "Submitted to external endpoint.",
                "submittedAt": submitted_at,
            }
        except Exception as relay_err:
            fallback_err = str(relay_err)[:240]
            print(f"[External Relay Fallback -> MongoDB] scope={scope}: {fallback_err}")

    doc = {
        "id": f"sub_{int(time.time() * 1000)}_{secrets.token_hex(3)}",
        "answers": clean_answers,
        "submittedAt": submitted_at,
        "ip": client_ip,
        "country": client_country,
        "location": client_location,
        "browser": client_browser,
        "source": origin_source,
        **tz_meta,
        **(extra_doc or {}),
    }
    if fallback_err:
        doc["storageFallback"] = "mongodb"
        doc["relayError"] = fallback_err
    mongo_col.insert_one(doc)
    doc.pop("_id", None)
    return 201, {
        "success": True,
        "storage": "mongodb_fallback" if fallback_err else "mongodb",
        "message": "Application transmitted successfully.",
        "submission": doc,
    }


@collections_bp.route("/api/site_config", methods=["GET", "PUT", "POST"])
@collections_bp.route("/api/site-config", methods=["GET", "PUT", "POST"])
@collections_bp.route("/api/config", methods=["GET", "PUT", "POST"])
def site_config_route():
    if request.method == "GET":
        config = read_data_file("site_config.json")
        if config is None:
            return error_response(404, "Configuration not found")
        config["cloudinaryEnabled"] = get_cloudinary_enabled()
        if isinstance(config.get("recruitment"), dict):
            if get_current_user():
                config["recruitment"]["sheetUrl"] = _get_form_destination("recruitment")
            else:
                config["recruitment"].pop("sheetUrl", None)
                config["recruitment"].pop("submitUrl", None)
        return json_response(200, config)

    user = get_current_user()
    if not user:
        return error_response(401, "Administrative authorization required to update settings")

    try:
        body = request.get_json(force=True, silent=False) or {}
        current_config = read_data_file("site_config.json") or {}
        current_rec = current_config.get("recruitment") or {}
        current_contact = current_config.get("contact") or {}

        cloudinary_flag = get_cloudinary_enabled()
        if "cloudinaryEnabled" in body and user.get("role") == "super_admin":
            cloudinary_flag = bool(body["cloudinaryEnabled"])
            settings_col.update_one(
                {"_id": "global"},
                {"$set": {"cloudinaryEnabled": cloudinary_flag, "updatedAt": utc_now(), "updatedBy": user["email"]}},
                upsert=True,
            )

        if "recruitment" in body and isinstance(body["recruitment"], dict):
            rec = body["recruitment"]
            form_fields = (
                _sanitize_form_fields(rec.get("formFields"))
                if "formFields" in rec
                else _sanitize_form_fields(current_rec.get("formFields"))
            )
            if "sheetUrl" in rec or "submitUrl" in rec:
                _save_form_destination("recruitment", str(rec.get("sheetUrl") or rec.get("submitUrl") or ""))
            next_rec = {
                "isOpen": bool(rec.get("isOpen")),
                "badge": str(rec.get("badge") or "")[:100],
                "heading": str(rec.get("heading") or "")[:100],
                "notice": str(rec.get("notice") or "")[:500],
                "openHeading": str(rec.get("openHeading") if "openHeading" in rec else current_rec.get("openHeading") or "RECRUITMENT INTAKE")[:120],
                "openNotice": str(rec.get("openNotice") if "openNotice" in rec else current_rec.get("openNotice") or "")[:600],
                "applyLink": str(rec.get("applyLink") or "")[:300],
                "registerButtonLabel": str(rec.get("registerButtonLabel") or "")[:80],
                "submitButtonLabel": str(rec.get("submitButtonLabel") or "")[:80],
                "oneSubmissionPerIp": bool(rec.get("oneSubmissionPerIp", False)),
                "blockVpn": bool(rec.get("blockVpn", False)),
                "showResultsAfterEnd": bool(rec.get("showResultsAfterEnd", False)),
                "formFields": form_fields,
            }
        else:
            next_rec = current_rec

        if "contact" in body and isinstance(body["contact"], dict):
            contact = body["contact"]
            next_contact = {
                "email": str(contact.get("email") or "")[:100],
                "phone": str(contact.get("phone") if "phone" in contact else current_contact.get("phone") or "")[:50],
                "location": str(contact.get("location") or "")[:300],
                "linkedin": str(contact.get("linkedin") or "")[:200],
                "instagram": str(contact.get("instagram") or "")[:200],
                "youtube": str(contact.get("youtube") or "")[:200],
                "whatsapp": str(contact.get("whatsapp") or "")[:200],
            }
        else:
            next_contact = current_contact

        updated_config = {
            **current_config,
            "cloudinaryEnabled": cloudinary_flag,
            "recruitment": next_rec,
            "contact": next_contact,
        }
        write_data_file("site_config.json", updated_config)
        if "recruitment" in body and isinstance(body["recruitment"], dict):
            _sync_static_results_snapshot(
                "recruitment",
                bool(next_rec.get("showResultsAfterEnd")) and not bool(next_rec.get("isOpen")),
            )
        set_pending_changes(True)

        target = get_deployment_target()
        auto_pub = body.get("autoPublish", True)
        can_publish = (target == "test") or (user.get("role") == "super_admin")
        publish_started = start_publish_job(target, user["email"]) if (auto_pub and can_publish) else False

        if publish_started:
            msg = f"Site configuration saved — deploying to {target.upper()}..."
        elif auto_pub and not can_publish:
            msg = "Site configuration saved. Only Super Admin can deploy directly to PROD."
        else:
            msg = "Site configuration saved. Click Publish to push to website."

        return json_response(
            200,
            {
                "message": msg,
                "config": updated_config,
                "deploymentTarget": target,
                "publishStarted": publish_started,
            },
        )
    except Exception as err:
        return error_response(400, "Invalid settings payload", err)


@collections_bp.route("/api/sheets/status", methods=["GET"])
def sheets_status():
    if not get_current_user():
        return error_response(401, "Administrative authorization required")
    return json_response(200, get_sheets_integration_status())


def _compute_scope_analytics(scope: str, use_live_request: bool = False) -> dict | None:
    clean_scope = str(scope or "recruitment").strip()
    is_event = clean_scope.startswith("events:")
    heading = "Recruitment Intake"
    notice = ""
    form_fields: list[dict] = []
    has_sheet = False
    is_ended = False
    show_results_after_end = False
    results_published = False

    if is_event:
        event_id = clean_scope.split(":", 1)[1]
        events = (read_collection_for_request("events", expected_id=event_id) if use_live_request else read_data_file("events.json")) or []
        ev_list = events if isinstance(events, list) else (events.get("events") or [])
        ev = next((e for e in ev_list if isinstance(e, dict) and e.get("id") == event_id), None)
        if not ev:
            return None
        cfg = ev.get("formConfig") or {}
        heading = str(cfg.get("heading") or ev.get("title") or "Event Form")
        notice = str(cfg.get("notice") or "")
        form_fields = cfg.get("formFields") or []
        show_results_after_end = bool(cfg.get("showResultsAfterEnd", False))
        results_published = bool(cfg.get("resultsPublished", False))
        vis_doc = settings_col.find_one({"_id": f"results_visibility:{clean_scope}"})
        if vis_doc and "published" in vis_doc:
            results_published = bool(vis_doc["published"])
        has_sheet = bool(_get_form_destination(clean_scope) or str(cfg.get("sheetUrl") or cfg.get("submitUrl") or "").strip())
        end_ts = ev.get("endTime")
        if end_ts not in (None, ""):
            end_sec = float(end_ts) / 1000.0 if float(end_ts) > 10_000_000_000 else float(end_ts)
            is_ended = time.time() > end_sec
        subs = list(event_submissions_col.find({"eventId": event_id}, {"_id": 0}).sort("submittedAt", -1))
    else:
        cfg_data = (read_collection_for_request("site_config") if use_live_request else read_data_file("site_config.json")) or {}
        rec = cfg_data.get("recruitment") or {}
        heading = str(rec.get("openHeading") or rec.get("heading") or "Recruitment Intake")
        notice = str(rec.get("openNotice") or rec.get("notice") or "")
        form_fields = rec.get("formFields") or []
        show_results_after_end = bool(rec.get("showResultsAfterEnd", False))
        results_published = show_results_after_end
        has_sheet = bool(_get_form_destination("recruitment") or str(rec.get("sheetUrl") or rec.get("submitUrl") or "").strip())
        is_ended = not bool(rec.get("isOpen", False))
        subs = list(submissions_col.find({}, {"_id": 0}).sort("submittedAt", -1))

    logs = list(submission_logs_col.find({"scope": clean_scope}, {"_id": 0}).sort("submittedAt", -1))
    tallies = list(poll_tallies_col.find({"scope": clean_scope}, {"_id": 0}))

    choice_counts: dict[str, dict[str, int]] = {}
    text_answers: dict[str, list[dict]] = {}
    country_counts: dict[str, int] = {}

    for d in subs:
        c = str(d.get("country") or "Unknown").strip() or "Unknown"
        country_counts[c] = country_counts.get(c, 0) + 1
        ans = d.get("answers") or {}
        for label, val in ans.items():
            if isinstance(val, list):
                bucket = choice_counts.setdefault(label, {})
                for item in val:
                    s = str(item).strip()
                    if s:
                        bucket[s] = bucket.get(s, 0) + 1
            elif val not in (None, ""):
                s = str(val).strip()
                bucket = choice_counts.setdefault(label, {})
                bucket[s] = bucket.get(s, 0) + 1
                text_answers.setdefault(label, []).append({
                    "id": d.get("id", ""),
                    "value": s,
                    "submittedAt": d.get("submittedAt", ""),
                    "country": c,
                })

    for l in logs:
        c = str(l.get("country") or "Unknown").strip() or "Unknown"
        country_counts[c] = country_counts.get(c, 0) + 1

    for t in tallies:
        lbl = str(t.get("label") or "").strip()
        opt = str(t.get("option") or "").strip()
        cnt = int(t.get("count") or 0)
        if lbl and opt and cnt > 0:
            bucket = choice_counts.setdefault(lbl, {})
            bucket[opt] = bucket.get(opt, 0) + cnt

    question_stats = []
    seen_labels = set()
    all_fields = list(form_fields or [])
    for extra_lbl in choice_counts.keys():
        if not any(isinstance(f, dict) and f.get("label") == extra_lbl for f in all_fields):
            all_fields.append({"id": extra_lbl, "label": extra_lbl, "type": "poll", "options": list(choice_counts[extra_lbl].keys())})

    for f in all_fields:
        if not isinstance(f, dict):
            continue
        label = str(f.get("label") or "").strip()
        if not label or label in seen_labels:
            continue
        seen_labels.add(label)
        ftype = str(f.get("type") or "text").strip().lower()
        is_choice = ftype in ("poll", "radio", "checkbox", "select")
        opt_images = f.get("optionImages") if isinstance(f.get("optionImages"), dict) else {}

        if is_choice:
            counts_map = dict(choice_counts.get(label) or {})
            for opt in (f.get("options") or []):
                opt_s = str(opt).strip()
                if opt_s and opt_s not in counts_map:
                    counts_map[opt_s] = 0
            total_votes = sum(counts_map.values())
            sorted_opts = sorted(counts_map.items(), key=lambda kv: (-kv[1], kv[0]))
            rankings = []
            for idx, (opt_name, cnt) in enumerate(sorted_opts, start=1):
                pct = round((cnt / total_votes) * 100.0, 1) if total_votes > 0 else 0.0
                rankings.append({
                    "rank": idx,
                    "option": opt_name,
                    "count": cnt,
                    "percentage": pct,
                    "image": opt_images.get(opt_name, ""),
                })
            question_stats.append({
                "id": f.get("id") or label,
                "label": label,
                "type": ftype,
                "isChoice": True,
                "isPoll": ftype == "poll",
                "image": f.get("image") or "",
                "options": [str(o) for o in (f.get("options") or [])],
                "optionImages": opt_images,
                "totalVotes": total_votes,
                "rankings": rankings,
            })
        else:
            vals = text_answers.get(label, [])
            question_stats.append({
                "id": f.get("id") or label,
                "label": label,
                "type": ftype,
                "isChoice": False,
                "isPoll": False,
                "image": f.get("image") or "",
                "options": [],
                "optionImages": {},
                "totalResponses": len(vals),
                "responses": vals,
            })

    country_breakdown = [
        {"country": k, "count": v}
        for k, v in sorted(country_counts.items(), key=lambda kv: (-kv[1], kv[0]))
    ]
    flagged_review_count = sum(1 for item in (*subs, *logs) if item.get("timezoneMismatch") or item.get("reviewFlag"))
    return {
        "scope": clean_scope,
        "heading": heading,
        "notice": notice,
        "totalResponses": len(subs) + len(logs),
        "mongoResponsesCount": len(subs),
        "sheetLogsCount": len(logs),
        "flaggedReviewCount": flagged_review_count,
        "hasSheet": has_sheet,
        "isEnded": is_ended,
        "showResultsAfterEnd": show_results_after_end,
        "resultsPublished": results_published,
        "fields": all_fields,
        "questionStats": question_stats,
        "countryBreakdown": country_breakdown,
        "submissions": subs,
        "telemetryLogs": logs,
    }


@collections_bp.route("/api/forms/analytics", methods=["GET"])
def get_form_admin_analytics():
    if not get_current_user():
        return error_response(401, "Administrative authorization required")
    scope = str(request.args.get("scope") or "recruitment").strip()
    stats = _compute_scope_analytics(scope, use_live_request=False)
    if not stats:
        return error_response(404, "Form not found.")
    return json_response(200, stats)


def _build_public_results_payload(stats: dict) -> dict:
    poll_questions = [q for q in stats["questionStats"] if q.get("isPoll")]
    target_questions = poll_questions or [q for q in stats["questionStats"] if q.get("isChoice")]

    public_questions = [
        {
            "id": q["id"],
            "label": q["label"],
            "type": q["type"],
            "isChoice": q["isChoice"],
            "isPoll": q["isPoll"],
            "image": q["image"],
            "rankings": [
                {
                    "rank": r["rank"],
                    "option": r["option"],
                    "count": int(r.get("count") or 0),
                    **({"image": r["image"]} if r.get("image") else {}),
                }
                for r in q.get("rankings", [])
            ],
        }
        for q in target_questions
    ]
    return {
        "scope": stats["scope"],
        "heading": stats["heading"],
        "notice": stats["notice"],
        "ended": True,
        "publishedAt": utc_now().isoformat(),
        "questions": public_questions,
    }


def _sync_static_results_snapshot(scope: str, should_publish: bool) -> bool:
    """Stores or removes a scope's public rankings snapshot in frontend/public/data/results.json."""
    existing = read_data_file("results.json")
    all_results = dict(existing) if isinstance(existing, dict) else {}

    if should_publish:
        stats = _compute_scope_analytics(scope, use_live_request=False)
        if not stats or not stats.get("isEnded"):
            return False
        all_results[scope] = _build_public_results_payload(stats)
        write_data_file("results.json", all_results)
        return True

    if scope in all_results:
        all_results.pop(scope, None)
        write_data_file("results.json", all_results)
        return True
    return False


@collections_bp.route("/api/forms/public-results", methods=["GET"])
def get_public_form_results():
    scope = str(request.args.get("scope") or "recruitment").strip()
    stats = _compute_scope_analytics(scope, use_live_request=True)
    if not stats:
        return error_response(404, "Form not found.")
    if scope.startswith("events:"):
        if not stats.get("resultsPublished"):
            return error_response(403, "Vote results have not been published yet.")
    elif not stats["showResultsAfterEnd"]:
        return error_response(403, "Results viewing is not enabled for this form.")
    if not stats["isEnded"]:
        return error_response(403, "Results will be visible only after the form deadline ends.")

    return json_response(200, _build_public_results_payload(stats))


@collections_bp.route("/api/polls/results", methods=["GET"])
def get_poll_results():
    scope = str(request.args.get("scope") or "recruitment").strip()
    analytics = _compute_scope_analytics(scope, use_live_request=True)
    if not analytics:
        return json_response(200, {"scope": scope, "results": {}, "totalSubmissions": 0})
    counts = {
        q["label"]: {r["option"]: r["count"] for r in q["rankings"]}
        for q in analytics["questionStats"]
        if q.get("isChoice")
    }
    return json_response(200, {"scope": scope, "results": counts, "totalSubmissions": analytics["totalResponses"]})


def _execute_protected_submission(
    scope: str,
    form_fields: list[dict],
    one_per_ip: bool,
    block_vpn: bool,
    dest_url: str,
    mongo_col,
    extra_doc: dict | None = None,
):
    client_ip = get_client_ip()
    user_agent = request.headers.get("User-Agent") or ""

    ua_bad, ua_reason = is_suspicious_user_agent(user_agent)
    if ua_bad:
        return json_response(403, {"error": ua_reason, "code": "BOT_DETECTED", "status": 403})

    try:
        body = request.get_json(force=True, silent=False) or {}
    except Exception:
        return error_response(400, "Malformed JSON submission payload.")
    if not isinstance(body, dict):
        return error_response(400, "Invalid submission payload.")

    if body.get("honeypot") or body.get("website") or body.get("fax"):
        return json_response(403, {"error": "Automated bot activity detected.", "code": "BOT_DETECTED", "status": 403})

    token = get_submission_token_from_request(body)
    session_doc, session_err = validate_form_session(token, client_ip, user_agent)
    if not session_doc:
        return json_response(401, {"error": session_err, "code": "AUTH_REQUIRED", "status": 401})

    if block_vpn:
        vpn_info = check_vpn_or_proxy(client_ip, request.headers, str(body.get("timezone") or "").strip())
        if vpn_info.get("isVpn"):
            return json_response(
                403,
                {
                    "error": "VPN, Proxy, or Tor connections are blocked for this form. Disable your VPN/proxy and try again.",
                    "code": "VPN_BLOCKED",
                    "detail": vpn_info.get("reason", ""),
                    "status": 403,
                },
            )

    if isinstance(body.get("answers"), dict):
        raw_answers = body["answers"]
    else:
        raw_answers = {
            k: v
            for k, v in body.items()
            if k not in ("sessionToken", "honeypot", "website", "fax", "source", "browser", "timezone")
        }

    clean_answers = _clean_answers_dict(raw_answers)
    if not clean_answers:
        return error_response(400, "Form answers are required.")

    field_err = _validate_answers_against_fields(clean_answers, form_fields)
    if field_err:
        return error_response(400, field_err)

    source = body.get("source")
    browser = body.get("browser")
    tz = body.get("timezone")
    ordered_headers = [f.get("label", "") for f in (form_fields or []) if f.get("label")]

    lock_key = f"{scope}:{client_ip}"
    if one_per_ip:
        try:
            form_ip_locks_col.insert_one(
                {"lock_key": lock_key, "expires_at": utc_now() + timedelta(seconds=30)}
            )
        except DuplicateKeyError:
            return json_response(
                409,
                {
                    "error": "Only 1 submission per IP address is permitted for this form.",
                    "code": "DUPLICATE_IP_SUBMISSION",
                    "status": 409,
                },
            )

    try:
        if one_per_ip and has_ip_submitted(scope, client_ip):
            return json_response(
                409,
                {
                    "error": "Only 1 submission per IP address is allowed for this form. A submission from your IP has already been recorded.",
                    "code": "DUPLICATE_IP_SUBMISSION",
                    "status": 409,
                },
            )

        status_code, payload = _record_form_submission(
            clean_answers,
            dest_url,
            ordered_headers,
            mongo_col,
            scope=scope,
            source=source,
            browser=browser,
            timezone_str=tz,
            extra_doc=extra_doc,
            form_fields=form_fields,
        )
        return json_response(status_code, payload)
    finally:
        if one_per_ip:
            form_ip_locks_col.delete_one({"lock_key": lock_key})


@collections_bp.route("/api/recruitment/submit", methods=["POST"])
def submit_recruitment_form():
    limited, retry_after = check_rate_limit(get_client_ip(), "recruitment_submit", 15, 60)
    if limited:
        resp = error_response(429, f"Too many submissions. Try again in {retry_after}s.")
        resp.headers["Retry-After"] = str(retry_after)
        return resp

    cfg = read_collection_for_request("site_config") or {}
    rec = cfg.get("recruitment") or {}
    if not rec.get("isOpen"):
        return error_response(403, "Recruitment window is currently closed.")

    try:
        dest_url = _get_form_destination("recruitment") or str(rec.get("sheetUrl") or rec.get("submitUrl") or "").strip()
        return _execute_protected_submission(
            scope="recruitment",
            form_fields=rec.get("formFields") or [],
            one_per_ip=bool(rec.get("oneSubmissionPerIp", False)),
            block_vpn=bool(rec.get("blockVpn", False)),
            dest_url=dest_url,
            mongo_col=submissions_col,
        )
    except Exception as err:
        return error_response(500, f"Submission error: {err}", err)


@collections_bp.route("/api/events/<event_id>/submit", methods=["POST"])
def submit_event_form(event_id: str):
    limited, retry_after = check_rate_limit(get_client_ip(), f"event_submit:{event_id}", 15, 60)
    if limited:
        resp = error_response(429, f"Too many submissions. Try again in {retry_after}s.")
        resp.headers["Retry-After"] = str(retry_after)
        return resp

    events = read_collection_for_request("events", expected_id=event_id) or []
    ev_list = events if isinstance(events, list) else (events.get("events") or [])
    ev = next((e for e in ev_list if isinstance(e, dict) and e.get("id") == event_id), None)
    if not ev:
        return error_response(404, "Event not found.")
    if not ev.get("hasForm"):
        return error_response(403, "Registration form is not enabled for this event.")

    end_ts = ev.get("endTime")
    if end_ts not in (None, ""):
        end_sec = float(end_ts) / 1000.0 if float(end_ts) > 10_000_000_000 else float(end_ts)
        if time.time() > end_sec:
            return error_response(403, "Registration is closed for past events.")

    try:
        form_cfg = ev.get("formConfig") or {}
        dest_url = _get_form_destination(f"events:{event_id}") or str(form_cfg.get("sheetUrl") or form_cfg.get("submitUrl") or "").strip()
        return _execute_protected_submission(
            scope=f"events:{event_id}",
            form_fields=form_cfg.get("formFields") or [],
            one_per_ip=bool(form_cfg.get("oneSubmissionPerIp", False)),
            block_vpn=bool(form_cfg.get("blockVpn", False)),
            dest_url=dest_url,
            mongo_col=event_submissions_col,
            extra_doc={"eventId": event_id, "eventTitle": ev.get("title", "")},
        )
    except Exception as err:
        return error_response(500, f"Submission error: {err}", err)


@collections_bp.route("/api/events/<event_id>/publish-results", methods=["POST"])
def publish_event_vote_results(event_id: str):
    user = get_current_user()
    if not user:
        return error_response(401, "Administrative authorization required")

    body = request.get_json(force=True, silent=True) or {}
    publish_flag = bool(body.get("publish", True)) if isinstance(body, dict) else True

    current_data = read_data_file("events.json")
    if current_data is None:
        return error_response(404, "Events collection not found.")

    is_bare_array = isinstance(current_data, list)
    list_key = None if is_bare_array else (next(iter(current_data.keys()), None) or "events")
    items = list(current_data) if is_bare_array else list(current_data.get(list_key) or [])
    idx = next((i for i, e in enumerate(items) if isinstance(e, dict) and e.get("id") == event_id), -1)
    if idx == -1:
        return error_response(404, "Event not found.")

    ev = dict(items[idx])
    if not ev.get("hasForm"):
        return error_response(400, "No form or poll is configured for this event.")

    end_ts = ev.get("endTime")
    is_ended = False
    if end_ts not in (None, ""):
        end_sec = float(end_ts) / 1000.0 if float(end_ts) > 10_000_000_000 else float(end_ts)
        is_ended = time.time() > end_sec

    if publish_flag and not is_ended:
        return error_response(400, "Vote results can only be published after the event duration has ended.")

    next_fc = dict(ev.get("formConfig") or {})
    next_fc["resultsPublished"] = publish_flag
    if publish_flag:
        next_fc["resultsPublishedAt"] = utc_now().isoformat()
    else:
        next_fc.pop("resultsPublishedAt", None)
    ev["formConfig"] = next_fc
    items[idx] = ev

    updated_payload = items if is_bare_array else {**current_data, list_key: items}
    write_data_file("events.json", updated_payload)
    _sync_static_results_snapshot(f"events:{event_id}", publish_flag)
    set_pending_changes(True)

    settings_col.update_one(
        {"_id": f"results_visibility:events:{event_id}"},
        {"$set": {"published": publish_flag, "updatedAt": utc_now(), "updatedBy": user["email"]}},
        upsert=True,
    )

    target = get_deployment_target()
    auto_deploying = False
    if target != "prod" or user.get("role") == "super_admin":
        auto_deploying = start_publish_job(target, user["email"])

    msg = (
        f"Vote results published — deploying live to {target.upper()}..."
        if (publish_flag and auto_deploying)
        else (
            "Vote results marked published. Click Publish to push static events.json live."
            if publish_flag
            else f"Vote results hidden — updating {target.upper()}..."
            if auto_deploying
            else "Vote results hidden. Click Publish to push static events.json live."
        )
    )
    return json_response(
        200,
        {
            "success": True,
            "eventId": event_id,
            "resultsPublished": publish_flag,
            "autoDeploying": auto_deploying,
            "target": target,
            "message": msg,
        },
    )


@collections_bp.route("/api/events/<event_id>/submissions", methods=["GET"])
@collections_bp.route("/api/events/<event_id>/submissions/<sub_id>", methods=["DELETE"])
def manage_event_submissions(event_id: str, sub_id: str | None = None):
    if not get_current_user():
        return error_response(401, "Administrative authorization required")

    if request.method == "DELETE" and sub_id:
        res = event_submissions_col.delete_one({"eventId": event_id, "id": sub_id})
        if res.deleted_count == 0:
            res = submission_logs_col.delete_one({"scope": f"events:{event_id}", "id": sub_id})
        if res.deleted_count == 0:
            return error_response(404, "Submission not found")
        return json_response(200, {"message": "Submission deleted"})

    docs = list(event_submissions_col.find({"eventId": event_id}, {"_id": 0}).sort("submittedAt", -1))
    logs = list(submission_logs_col.find({"scope": f"events:{event_id}"}, {"_id": 0}).sort("submittedAt", -1))
    return json_response(200, {"submissions": docs, "telemetryLogs": logs, "total": len(docs) + len(logs)})


@collections_bp.route("/api/recruitment/submissions", methods=["GET"])
@collections_bp.route("/api/recruitment/submissions/<sub_id>", methods=["DELETE"])
def manage_recruitment_submissions(sub_id: str | None = None):
    user = get_current_user()
    if not user:
        return error_response(401, "Administrative authorization required")

    if request.method == "DELETE" and sub_id:
        res = submissions_col.delete_one({"id": sub_id})
        if res.deleted_count == 0:
            res = submission_logs_col.delete_one({"scope": "recruitment", "id": sub_id})
        if res.deleted_count == 0:
            return error_response(404, "Submission not found")
        return json_response(200, {"message": "Submission deleted"})

    docs = list(submissions_col.find({}, {"_id": 0}).sort("submittedAt", -1))
    logs = list(submission_logs_col.find({"scope": "recruitment"}, {"_id": 0}).sort("submittedAt", -1))
    return json_response(200, {"submissions": docs, "telemetryLogs": logs, "total": len(docs) + len(logs)})


@collections_bp.route("/api/forms/dismiss-flag", methods=["POST"])
def dismiss_submission_review_flag():
    user = get_current_user()
    if not user:
        return error_response(401, "Administrative authorization required")
    body = request.get_json(force=True, silent=True) or {}
    scope = str(body.get("scope") or "").strip()
    record_id = str(body.get("id") or "").strip()
    if not scope or not record_id:
        return error_response(400, "scope and id are required.")
    update_doc = {
        "$set": {
            "timezoneMismatch": False,
            "reviewFlag": "",
            "reviewReason": "",
            "reviewApprovedBy": user.get("email", ""),
        }
    }
    res_count = 0
    if scope.startswith("events:"):
        event_id = scope.split(":", 1)[1]
        res_count += event_submissions_col.update_one({"eventId": event_id, "id": record_id}, update_doc).modified_count
    else:
        res_count += submissions_col.update_one({"id": record_id}, update_doc).modified_count
    res_count += submission_logs_col.update_one({"scope": scope, "id": record_id}, update_doc).modified_count
    if res_count == 0:
        return error_response(404, "Flagged record not found.")
    return json_response(200, {"success": True, "message": "Review flag cleared."})


@collections_bp.route("/api/forms/audit", methods=["POST"])
def audit_form_submissions():
    if not get_current_user():
        return error_response(401, "Administrative authorization required")
    body = request.get_json(force=True, silent=True) or {}
    scope = str(body.get("scope") or "recruitment").strip()
    if scope.startswith("events:"):
        event_id = scope.split(":", 1)[1]
        docs = list(event_submissions_col.find({"eventId": event_id}, {"_id": 0}).sort("submittedAt", 1))
    else:
        docs = list(submissions_col.find({}, {"_id": 0}).sort("submittedAt", 1))
    report = run_strict_submission_audit(docs)
    report["scope"] = scope
    return json_response(200, report)


@collections_bp.route("/api/forms/audit-clean", methods=["POST"])
def clean_audited_form_submissions():
    if not get_current_user():
        return error_response(401, "Administrative authorization required")
    body = request.get_json(force=True, silent=True) or {}
    scope = str(body.get("scope") or "").strip()
    raw_ids = body.get("ids")
    if not scope or not isinstance(raw_ids, list):
        return error_response(400, "scope and ids list are required.")
    clean_ids = [str(i).strip() for i in raw_ids if str(i).strip()]
    if not clean_ids:
        return json_response(200, {"success": True, "deleted": 0})
    if scope.startswith("events:"):
        event_id = scope.split(":", 1)[1]
        res = event_submissions_col.delete_many({"eventId": event_id, "id": {"$in": clean_ids}})
    else:
        res = submissions_col.delete_many({"id": {"$in": clean_ids}})
    return json_response(200, {"success": True, "deleted": res.deleted_count, "message": f"Removed {res.deleted_count} submission(s)."})


@collections_bp.route("/api/<collection_name>", methods=["GET", "POST"])
@collections_bp.route("/api/<collection_name>/<path:item_id>", methods=["GET", "PUT", "DELETE"])
def collection_crud(collection_name: str, item_id: str | None = None):
    if collection_name not in VALID_COLLECTIONS:
        return error_response(404, "Endpoint does not exist")

    file_name = VALID_COLLECTIONS[collection_name]
    current_data = read_data_file(file_name)
    if current_data is None:
        return error_response(404, f'Collection "{collection_name}" not found')

    is_bare_array = isinstance(current_data, list)
    list_key = None if is_bare_array else (next(iter(current_data.keys()), None) or collection_name)
    items = list(current_data) if is_bare_array else list(current_data.get(list_key) or [])

    if request.method == "GET":
        is_auth_user = bool(get_current_user())
        if item_id is None:
            if collection_name == "events" and is_auth_user:
                for ev in items:
                    if isinstance(ev, dict) and ev.get("id") and isinstance(ev.get("formConfig"), dict):
                        ev["formConfig"]["sheetUrl"] = _get_form_destination(f"events:{ev['id']}")
            return json_response(200, current_data if is_bare_array else {**current_data, list_key: items})
        found = next(
            (
                i
                for i in items
                if (isinstance(i, dict) and (i.get("id") == item_id or i.get("image") == item_id)) or i == item_id
            ),
            None,
        )
        if found is None:
            return error_response(404, f'Item "{item_id}" not found in {collection_name}')
        if collection_name == "events" and is_auth_user and isinstance(found, dict) and isinstance(found.get("formConfig"), dict):
            found = {**found, "formConfig": {**found["formConfig"], "sheetUrl": _get_form_destination(f"events:{item_id}")}}
        return json_response(200, found)

    user = get_current_user()
    if not user:
        return error_response(401, f"Administrative authorization required to modify {collection_name}")

    is_super = user.get("role") == "super_admin"

    def _validate_admin_media_paths(payload: dict) -> str | None:
        if is_super:
            return None
        allowed_prefixes = {
            "events": {"image": ("/images/events/",)},
            "members": {"image": ("/images/members/", "images/members/")},
            "achievements": {"image": ("/images/achievements/",)},
            "magazines": {"coverImage": ("/images/publications/",), "pdfUrl": ("/pdfs/",)},
        }
        rules = allowed_prefixes.get(collection_name, {})
        for field, prefixes in rules.items():
            if field in payload and payload[field]:
                val = str(payload[field]).strip()
                if not any(val.startswith(p) for p in prefixes):
                    return f'Regular admins cannot set custom paths for "{field}". Allowed folder: {prefixes[0]}'
        return None

    def _normalize_member_tenure(payload: dict, existing: dict | None = None, is_create: bool = False) -> str | None:
        if collection_name != "members":
            return None
        category = str(payload.get("category") or (existing or {}).get("category") or "").strip().lower()
        if category == "faculty":
            payload.pop("tenureStart", None)
            payload.pop("tenureEnd", None)
            payload.pop("tenure", None)
            if existing is not None:
                existing.pop("tenure", None)
            return None

        if "tenureStart" in payload or "tenureEnd" in payload:
            s_val = str(payload.pop("tenureStart", "") or "").strip()
            e_val = str(payload.pop("tenureEnd", "") or "").strip()
            payload["tenure"] = {"startDate": s_val or "2026-06-01", "endDate": e_val or "2027-06-30"}

        ten = payload.get("tenure")
        if ten is None:
            if is_create:
                payload["tenure"] = {"startDate": "2026-06-01", "endDate": "2027-06-30"}
            return None

        if isinstance(ten, str):
            years = re.findall(r"\d{4}", ten)
            if len(years) >= 2:
                ten = {"startDate": f"{years[0]}-06-01", "endDate": f"{years[1]}-06-30"}
            elif len(years) == 1:
                ten = {"startDate": f"{years[0]}-06-01", "endDate": f"{years[0]}-06-30"}
            else:
                return 'Invalid "tenure" string. Provide { "startDate": "YYYY-MM-DD", "endDate": "YYYY-MM-DD" }.'
            payload["tenure"] = ten

        if not isinstance(ten, dict):
            return '"tenure" must be an object with "startDate" and "endDate" (YYYY-MM-DD).'

        start_s = str(ten.get("startDate") or "").strip()
        end_s = str(ten.get("endDate") or "").strip()
        try:
            start_dt = datetime.strptime(start_s, "%Y-%m-%d").date()
            end_dt = datetime.strptime(end_s, "%Y-%m-%d").date()
        except ValueError:
            return 'Invalid tenure date format. Use "YYYY-MM-DD" for startDate and endDate.'
        if end_dt < start_dt:
            return "Tenure endDate cannot be earlier than startDate."

        payload["tenure"] = {"startDate": start_s, "endDate": end_s}
        return None

    def _normalize_magazine_year(payload: dict, existing: dict | None = None, is_create: bool = False) -> str | None:
        if collection_name != "magazines":
            return None
        if "academicYearStart" in payload or "academicYearEnd" in payload:
            s_val = str(payload.pop("academicYearStart", "") or "").strip()
            e_val = str(payload.pop("academicYearEnd", "") or "").strip()
            payload["year"] = {"startDate": s_val or "2025-06-01", "endDate": e_val or "2026-06-30"}

        yr = payload.get("year")
        if yr is None:
            if is_create:
                payload["year"] = {"startDate": "2025-06-01", "endDate": "2026-06-30"}
            return None

        if isinstance(yr, str):
            years = re.findall(r"\d{4}", yr)
            if len(years) >= 2:
                yr = {"startDate": f"{years[0]}-06-01", "endDate": f"{years[1]}-06-30"}
            elif len(years) == 1:
                yr = {"startDate": f"{years[0]}-06-01", "endDate": f"{int(years[0]) + 1}-06-30"}
            else:
                return 'Invalid "year" string. Provide { "startDate": "YYYY-MM-DD", "endDate": "YYYY-MM-DD" }.'
            payload["year"] = yr

        if not isinstance(yr, dict):
            return '"year" must be an object with "startDate" and "endDate" (YYYY-MM-DD).'

        start_s = str(yr.get("startDate") or "").strip()
        end_s = str(yr.get("endDate") or "").strip()
        try:
            start_dt = datetime.strptime(start_s, "%Y-%m-%d").date()
            end_dt = datetime.strptime(end_s, "%Y-%m-%d").date()
        except ValueError:
            return 'Invalid academic year date format. Use "YYYY-MM-DD" for startDate and endDate.'
        if end_dt < start_dt:
            return "Academic year endDate cannot be earlier than startDate."

        payload["year"] = {"startDate": start_s, "endDate": end_s}
        return None

    if request.method == "POST":
        try:
            body = request.get_json(force=True, silent=False) or {}
            if collection_name == "gallery":
                image_src = body if isinstance(body, str) else (body.get("image") or body.get("url"))
                if not image_src:
                    return error_response(400, "Image URL required for gallery")
                if not is_super and not str(image_src).startswith("/images/gallery/"):
                    return error_response(403, "Regular admins must upload gallery photos into /images/gallery/.")
                if all(isinstance(i, str) for i in items) and items:
                    items.append(str(image_src)[:500])
                else:
                    items.append({"image": str(image_src)[:500]})
            else:
                path_err = _validate_admin_media_paths(body)
                if path_err:
                    return error_response(403, path_err)
                if collection_name == "events":
                    for ts_field in ("startTime", "endTime"):
                        if ts_field in body and body[ts_field] not in (None, ""):
                            body[ts_field] = int(float(body[ts_field]))
                    body["hasForm"] = bool(body.get("hasForm"))
                    body["registerButtonLabel"] = str(body.get("registerButtonLabel") or "")[:80]
                    body["redirectUrl"] = str(body.get("redirectUrl") or "")[:500] if not body["hasForm"] else ""
                    raw_fc = body.get("formConfig") if isinstance(body.get("formConfig"), dict) else {}
                    if body["registerButtonLabel"] and not raw_fc.get("registerButtonLabel"):
                        raw_fc = {**raw_fc, "registerButtonLabel": body["registerButtonLabel"]}
                    sheet_url_val = str(raw_fc.get("sheetUrl") or raw_fc.get("submitUrl") or "").strip()
                    if body["hasForm"]:
                        body["formConfig"] = _sanitize_form_config(raw_fc, f"{body.get('title') or 'Event'} Registration")
                    elif "formConfig" in body:
                        body["formConfig"] = _sanitize_form_config(raw_fc)
                tenure_err = _normalize_member_tenure(body, is_create=True)
                if tenure_err:
                    return error_response(400, tenure_err)
                year_err = _normalize_magazine_year(body, is_create=True)
                if year_err:
                    return error_response(400, year_err)
                raw_id = body.get("id")
                clean_id = re.sub(r"[^a-zA-Z0-9_-]", "", str(raw_id)) if raw_id else f"{collection_name[0]}_{int(time.time() * 1000)}"
                if collection_name == "events" and body.get("hasForm"):
                    _save_form_destination(f"events:{clean_id}", sheet_url_val)
                items.append({**body, "id": clean_id})

            updated_payload = items if is_bare_array else {**current_data, list_key: items}
            write_data_file(file_name, updated_payload)
            set_pending_changes(True)
            return json_response(201, {"message": "Item created. Click Publish to push live.", "item": items[-1]})
        except Exception as err:
            return error_response(400, "Create operation failed", err)

    if request.method == "PUT" and item_id is not None:
        try:
            body = request.get_json(force=True, silent=False) or {}
            idx = next(
                (
                    idx
                    for idx, i in enumerate(items)
                    if (isinstance(i, dict) and (i.get("id") == item_id or i.get("image") == item_id)) or i == item_id
                ),
                -1,
            )
            if idx == -1:
                return error_response(404, f'Item "{item_id}" not found for update')

            if collection_name == "gallery":
                existing = items[idx]
                fallback_img = existing if isinstance(existing, str) else existing.get("image", "")
                new_img = str(body.get("image") or body.get("url") or fallback_img)[:500]
                if not is_super and not new_img.startswith("/images/gallery/"):
                    return error_response(403, "Regular admins must use /images/gallery/ paths.")
                items[idx] = new_img if isinstance(existing, str) else {"image": new_img}
            else:
                path_err = _validate_admin_media_paths(body)
                if path_err:
                    return error_response(403, path_err)
                if collection_name == "events":
                    for ts_field in ("startTime", "endTime"):
                        if ts_field in body and body[ts_field] not in (None, ""):
                            body[ts_field] = int(float(body[ts_field]))
                    if "hasForm" in body:
                        body["hasForm"] = bool(body["hasForm"])
                    if "registerButtonLabel" in body:
                        body["registerButtonLabel"] = str(body.get("registerButtonLabel") or "")[:80]
                    if "redirectUrl" in body:
                        body["redirectUrl"] = str(body.get("redirectUrl") or "")[:500]
                    if body.get("hasForm"):
                        body["redirectUrl"] = ""
                    if "formConfig" in body and isinstance(body["formConfig"], dict):
                        _save_form_destination(f"events:{item_id}", str(body["formConfig"].get("sheetUrl") or body["formConfig"].get("submitUrl") or ""))
                        existing_fc = items[idx].get("formConfig") if isinstance(items[idx], dict) and isinstance(items[idx].get("formConfig"), dict) else {}
                        raw_fc = dict(body["formConfig"])
                        if "resultsPublished" not in raw_fc and existing_fc.get("resultsPublished"):
                            raw_fc["resultsPublished"] = True
                        body["formConfig"] = _sanitize_form_config(raw_fc, f"{body.get('title') or items[idx].get('title') or 'Event'} Registration")
                merged_existing = dict(items[idx]) if isinstance(items[idx], dict) else {}
                tenure_err = _normalize_member_tenure(body, existing=merged_existing, is_create=False)
                if tenure_err:
                    return error_response(400, tenure_err)
                year_err = _normalize_magazine_year(body, existing=merged_existing, is_create=False)
                if year_err:
                    return error_response(400, year_err)
                items[idx] = {**merged_existing, **body, "id": item_id}

            updated_payload = items if is_bare_array else {**current_data, list_key: items}
            write_data_file(file_name, updated_payload)
            set_pending_changes(True)
            return json_response(200, {"message": "Item updated. Click Publish to push live.", "item": items[idx]})
        except Exception as err:
            return error_response(400, "Update operation failed", err)

    if request.method == "DELETE" and item_id is not None:
        initial_len = len(items)
        deleted_entries = []
        if collection_name == "gallery":
            target_norm = item_id.lstrip("/")
            kept = []
            for i in items:
                src = (i.get("image", "") if isinstance(i, dict) else str(i)).lstrip("/")
                if src == target_norm or target_norm in src:
                    deleted_entries.append(i)
                else:
                    kept.append(i)
            items = kept
        else:
            kept = []
            for i in items:
                if isinstance(i, dict) and i.get("id") == item_id:
                    deleted_entries.append(i)
                else:
                    kept.append(i)
            items = kept

        if len(items) == initial_len:
            return error_response(404, f'Item "{item_id}" not found for deletion')

        # Remove unreferenced local image/PDF files from frontend/public/
        def _extract_media_paths(entry) -> list[str]:
            if isinstance(entry, str):
                return [entry]
            if isinstance(entry, dict):
                return [str(entry[k]) for k in ("image", "coverImage", "pdfUrl") if entry.get(k)]
            return []

        remaining_paths = {p.lstrip("/") for rem in items for p in _extract_media_paths(rem)}
        public_root = (FRONTEND_DIR / "public").resolve()
        removed_files = []
        for del_entry in deleted_entries:
            for raw_path in _extract_media_paths(del_entry):
                norm = raw_path.strip().lstrip("/")
                if not (norm.startswith("images/") or norm.startswith("pdfs/")):
                    continue
                if norm in remaining_paths:
                    continue
                target_file = (public_root / norm).resolve()
                if public_root in target_file.parents and target_file.is_file():
                    try:
                        target_file.unlink()
                        track_repo_file_change(target_file, deleted=True)
                        removed_files.append(f"/{norm}")
                    except Exception:
                        pass

        updated_payload = items if is_bare_array else {**current_data, list_key: items}
        write_data_file(file_name, updated_payload)
        if collection_name == "events":
            _sync_static_results_snapshot(f"events:{item_id}", False)
        set_pending_changes(True)
        return json_response(200, {"message": "Item deleted. Click Publish to push live.", "removedFiles": removed_files})

    return error_response(405, "Method not allowed")

