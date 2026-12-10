    function escapeHtml(str) {
      if (str === null || str === undefined) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function sanitizeUrl(url, fallback = '') {
      if (!url) return fallback;
      const clean = String(url).trim();
      if (/^(https?:\/\/|\/|data:image\/)/i.test(clean)) return escapeHtml(clean);
      if (/^images\//i.test(clean)) return '/' + escapeHtml(clean);
      return fallback;
    }

    function formatEventTiming(ev) {
      if (ev.date) return ev.date;
      if (!ev.startTime) return 'TBA';
      const toMs = (t) => (t < 10000000000 ? t * 1000 : t);
      const start = new Date(toMs(ev.startTime));
      const opts = { month: 'short', day: 'numeric', year: 'numeric' };
      if (!ev.endTime || ev.endTime === ev.startTime) return start.toLocaleDateString('en-US', opts);
      const end = new Date(toMs(ev.endTime));
      return `${start.toLocaleDateString('en-US', opts)} – ${end.toLocaleDateString('en-US', opts)}`;
    }

    function computeEventStatus(ev) {
      if (ev.category) return ev.category;
      if (!ev.startTime) return 'past';
      const toMs = (t) => (t < 10000000000 ? t * 1000 : t);
      const now = Date.now();
      const s = toMs(ev.startTime);
      const e = ev.endTime ? toMs(ev.endTime) : s + 3600000;
      if (now < s) return 'upcoming';
      if (now <= e) return 'ongoing';
      return 'past';
    }

    // State
    const PORTAL_ROLE = window.__PORTAL_ROLE__ || (window.location.pathname.startsWith("/superadmin") ? "super_admin" : "admin");
    const AUTH_API_PREFIX = PORTAL_ROLE === "super_admin" ? "/api/superadmin/auth" : "/api/admin/auth";

    let currentTab = "overview";
    let activeFilter = "all";
    let searchQuery = "";
    let collectionData = {};
    let editingId = null;
    let currentUser = null;
    let cloudinaryEnabled = true;
    let deploymentTarget = "prod";
    let publishState = { running: false, pendingChanges: false };
    let publishPoller = null;
    let syncProdTestPoller = null;
    const busyState = {
      publish: false,
      syncLive: false,
      syncProdToTest: false,
      mutationCount: 0,
      mutationLabel: ""
    };

    function isConsoleBusy() {
      return Boolean(
        busyState.publish ||
        busyState.syncLive ||
        busyState.syncProdToTest ||
        busyState.mutationCount > 0
      );
    }

    function getActiveBusyLabel() {
      const envTag = deploymentTarget === "test" ? "TEST" : "PROD";
      if (busyState.publish) return `PUBLISHING → ${envTag}`;
      if (busyState.syncProdToTest) return "SYNCING PROD → TEST";
      if (busyState.syncLive) return "SYNCING FROM LIVE WEBSITE...";
      if (busyState.mutationCount > 0) return busyState.mutationLabel || "SAVING CHANGES...";
      return "";
    }

    function syncBusyUi() {
      const busy = isConsoleBusy();
      document.body.classList.toggle("cms-busy", busy);
      const pillText = document.getElementById("activity-pill-text");
      if (pillText && busy) {
        pillText.textContent = getActiveBusyLabel();
      }
      const syncProdBtn = document.getElementById("btn-sync-prod-test");
      if (syncProdBtn) {
        syncProdBtn.textContent = busyState.syncProdToTest ? "SYNCING..." : "SYNC PROD -> TEST";
      }
      const mutatingSelectors = [
        "#btn-publish-live",
        "#btn-sync-live",
        "#superadmin-deploy-toggle",
        "#superadmin-cloud-toggle",
        "#btn-sync-prod-test",
        ".cloud-switch-btn",
        ".btn-create",
        ".btn-edit:not(.btn-readonly-copy)",
        ".btn-delete",
        "#modal-form button[type='submit']",
        ".img-upload-row button",
        "#app-content form button[type='submit']"
      ].join(", ");
      document.querySelectorAll(mutatingSelectors).forEach(el => {
        if ("disabled" in el) el.disabled = busy;
      });
    }

    async function runWithBusy(label, fn) {
      if (isConsoleBusy()) {
        showToast("Operation in progress. Please wait...");
        return;
      }
      busyState.mutationCount += 1;
      busyState.mutationLabel = label;
      syncBusyUi();
      try {
        return await fn();
      } finally {
        busyState.mutationCount = Math.max(0, busyState.mutationCount - 1);
        if (busyState.mutationCount === 0) busyState.mutationLabel = "";
        syncBusyUi();
      }
    }

    function togglePw(id, btn) {
      const el = document.getElementById(id);
      if (!el) return;
      const show = el.type === "password";
      el.type = show ? "text" : "password";
      btn.textContent = show ? "Hide" : "Show";
    }

    function updatePwStrength(pw) {
      document.getElementById("rule-len").classList.toggle("ok", pw.length >= 8);
      document.getElementById("rule-case").classList.toggle("ok", /[A-Z]/.test(pw) && /[a-z]/.test(pw));
      document.getElementById("rule-num").classList.toggle("ok", /[0-9]/.test(pw));
      document.getElementById("rule-sym").classList.toggle("ok", /[^A-Za-z0-9]/.test(pw));
    }

    function checkRegMatch() {
      const pw = document.getElementById("reg-password").value;
      const cpw = document.getElementById("reg-confirm-password").value;
      const status = document.getElementById("reg-match-status");
      if (!cpw) { status.textContent = ""; return; }
      if (pw === cpw) {
        status.textContent = "MATCH";
        status.style.color = "var(--valo-green)";
      } else {
        status.textContent = "MISMATCH";
        status.style.color = "var(--valo-red)";
      }
    }

    function setAuthMode(mode) {
      ["login", "register", "forgot"].forEach(m => {
        document.getElementById(`mode-btn-${m}`).classList.toggle("active", m === mode);
        document.getElementById(`form-${m}`).style.display = (m === mode) ? "block" : "none";
      });
      document.getElementById("auth-error").textContent = "";
      document.getElementById("auth-success").style.display = "none";
    }

    function resetForgotFlow() {
      document.getElementById("form-forgot-request").style.display = "block";
      document.getElementById("form-forgot-reset").style.display = "none";
      document.getElementById("auth-error").textContent = "";
      document.getElementById("auth-success").style.display = "none";
    }

    async function apiRequest(endpoint, method = "GET", data = null) {
      const token = sessionStorage.getItem("greenovation_cms_token");
      const headers = { "Content-Type": "application/json" };
      if (token) headers["Authorization"] = `Bearer ${token}`;

      const opts = { method, headers, credentials: "include", cache: "no-store" };
      if (data) opts.body = JSON.stringify(data);

      const res = await fetch(endpoint, opts);
      if (res.status === 401) {
        showToast("Session expired. Console locked.");
        lockConsole();
        throw new Error("Authentication required");
      }
      if (res.status === 429) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || "Rate limit reached.");
        throw new Error(err.error || "Rate limit exceeded");
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error(err.error || "Operation failed");
      }
      return res.json();
    }

    async function handleLogin(e) {
      e.preventDefault();
      const errBox = document.getElementById("auth-error");
      const okBox = document.getElementById("auth-success");
      errBox.textContent = "";
      okBox.style.display = "none";

      const role = PORTAL_ROLE;
      const email = document.getElementById("login-email").value.trim();
      const password = document.getElementById("login-password").value;

      try {
        const res = await fetch(`${AUTH_API_PREFIX}/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ role, email, password })
        });
        const data = await res.json();
        if (res.ok && data.success) {
          sessionStorage.setItem("greenovation_cms_token", data.token);
          currentUser = data.user;
          document.getElementById("gatekeeper").style.display = "none";
          initApp();
        } else {
          errBox.textContent = data.error || "Invalid credentials or role mismatch.";
        }
      } catch {
        errBox.textContent = "Server unreachable. Ensure Flask CMS backend is active.";
      }
    }

    async function handleRegister(e) {
      e.preventDefault();
      const errBox = document.getElementById("auth-error");
      const okBox = document.getElementById("auth-success");
      errBox.textContent = "";
      okBox.style.display = "none";

      const role = PORTAL_ROLE;
      const email = document.getElementById("reg-email").value.trim();
      const password = document.getElementById("reg-password").value;
      const confirmPassword = document.getElementById("reg-confirm-password").value;
      const sponsorHash = document.getElementById("reg-hash").value.trim();

      if (password !== confirmPassword) {
        errBox.textContent = "Password and Confirm Password do not match.";
        return;
      }

      try {
        const res = await fetch(`${AUTH_API_PREFIX}/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role, email, password, confirmPassword, sponsorHash })
        });
        const data = await res.json();
        if (res.ok && data.success) {
          okBox.innerHTML = `
            <div style="color:var(--valo-green); font-weight:700; margin-bottom:0.35rem;">// ACCOUNT REGISTERED (${escapeHtml(data.user.role.toUpperCase())})</div>
            <div>Email: ${escapeHtml(data.user.email)}</div>
            <div style="margin-top:0.35rem;">Your Generated Authorization Hash:</div>
            <div style="color:var(--valo-green); font-weight:700; margin-top:0.2rem;">${escapeHtml(data.user.authHash)}</div>
          `;
          okBox.style.display = "block";
          e.target.reset();
          updatePwStrength("");
        } else {
          errBox.textContent = data.error || "Registration failed.";
        }
      } catch {
        errBox.textContent = "Server unreachable.";
      }
    }

    async function handleForgotRequest(e) {
      e.preventDefault();
      const errBox = document.getElementById("auth-error");
      const okBox = document.getElementById("auth-success");
      errBox.textContent = "";
      okBox.style.display = "none";
      const email = document.getElementById("forgot-email").value.trim();

      try {
        const res = await fetch("/api/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email })
        });
        const data = await res.json();
        if (res.ok && data.success) {
          document.getElementById("reset-email").value = email;
          document.getElementById("form-forgot-request").style.display = "none";
          document.getElementById("form-forgot-reset").style.display = "block";
          okBox.innerHTML = `${escapeHtml(data.message)}${data.smtpConfigured ? '' : '<br><span style="color:var(--valo-amber);">Note: SMTP is not configured in backend/.env — check backend terminal output for dev verification code.</span>'}`;
          okBox.style.display = "block";
        } else {
          errBox.textContent = data.error || "Could not send reset email.";
        }
      } catch {
        errBox.textContent = "Server unreachable.";
      }
    }

    async function handleResetSubmit(e) {
      e.preventDefault();
      const errBox = document.getElementById("auth-error");
      const okBox = document.getElementById("auth-success");
      errBox.textContent = "";
      okBox.style.display = "none";

      const email = document.getElementById("reset-email").value.trim();
      const code = document.getElementById("reset-code").value.trim();
      const newPassword = document.getElementById("reset-password").value;

      try {
        const res = await fetch("/api/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, code, newPassword })
        });
        const data = await res.json();
        if (res.ok && data.success) {
          resetForgotFlow();
          setAuthMode("login");
          document.getElementById("auth-success").textContent = data.message;
          document.getElementById("auth-success").style.display = "block";
        } else {
          errBox.textContent = data.error || "Reset failed.";
        }
      } catch {
        errBox.textContent = "Server unreachable.";
      }
    }

    async function lockConsole() {
      try { await apiRequest("/api/auth/logout", "POST"); } catch {}
      sessionStorage.removeItem("greenovation_cms_token");
      location.reload();
    }

    function showToast(msg) {
      const t = document.getElementById("toast");
      document.getElementById("toast-msg").textContent = msg;
      t.classList.add("show");
      setTimeout(() => t.classList.remove("show"), 3200);
    }

    function updateUserChrome() {
      if (!currentUser) return;
      const isSuper = currentUser.role === "super_admin";
      document.getElementById("user-telemetry").textContent = `// ${currentUser.email.toUpperCase()} :: ${isSuper ? 'SUPER ADMIN' : 'ADMIN'}`;
      const badge = document.getElementById("role-badge");
      badge.classList.toggle("badge-super", isSuper);
      document.getElementById("role-badge-text").textContent = isSuper ? "SUPER ADMIN" : "ADMIN";

      const cloudBtn = document.getElementById("superadmin-cloud-toggle");
      cloudBtn.style.display = isSuper ? "inline-flex" : "none";
      const deployBtn = document.getElementById("superadmin-deploy-toggle");
      deployBtn.style.display = isSuper ? "inline-flex" : "none";
      syncCloudinaryButtonUi();
      syncDeploymentButtonUi();
    }

    function syncDeploymentButtonUi() {
      const btn = document.getElementById("superadmin-deploy-toggle");
      const lbl = document.getElementById("deploy-toggle-label");
      const drawerEnv = document.getElementById("drawer-env-status");
      const isTest = deploymentTarget === "test";
      if (btn && lbl) {
        btn.classList.toggle("off", isTest);
        lbl.textContent = isTest ? "ENV: TEST" : "ENV: PROD";
      }
      if (drawerEnv) {
        drawerEnv.textContent = `ENV: ${isTest ? "TEST" : "PROD"} // ${publishState.pendingChanges ? "UNPUBLISHED EDITS" : "SYNCED"}`;
      }
      syncPublishButtonUi();
    }

    function syncPublishButtonUi() {
      const pubBtn = document.getElementById("btn-publish-live");
      busyState.publish = Boolean(publishState.running);
      if (pubBtn) {
        const envTag = deploymentTarget === "test" ? "TEST" : "PROD";
        if (publishState.running) {
          pubBtn.disabled = true;
          pubBtn.textContent = `PUBLISHING → ${envTag}`;
        } else {
          pubBtn.disabled = isConsoleBusy();
          pubBtn.textContent = publishState.pendingChanges
            ? `● PUBLISH CHANGES → ${envTag}`
            : `▲ PUBLISH → ${envTag}`;
        }
      }
      syncBusyUi();
    }

    function startPublishPolling() {
      if (publishPoller) return;
      publishPoller = setInterval(async () => {
        try {
          const st = await apiRequest("/api/publish", "GET");
          publishState = { running: Boolean(st.running), pendingChanges: Boolean(st.pendingChanges) };
          syncPublishButtonUi();
          if (!st.running) {
            clearInterval(publishPoller);
            publishPoller = null;
            collectionData = {};
            await fetchStats();
            await refreshActiveViewFromServer();
            showToast(st.lastStatus === "success" ? st.lastMessage : ("Publish failed: " + st.lastMessage));
          }
        } catch {
          clearInterval(publishPoller);
          publishPoller = null;
          publishState.running = false;
          syncPublishButtonUi();
        }
      }, 2500);
    }

    async function publishChangesLive() {
      if (isConsoleBusy()) { showToast("Another operation is in progress. Please wait..."); return; }
      const envTag = deploymentTarget === "test" ? "TEST (testenvironmentgcmsit.pages.dev)" : "PROD (greenovationclubmsit.pages.dev)";
      if (!confirm(`Build and publish current backend changes to ${envTag}?`)) return;
      try {
        const res = await apiRequest("/api/publish", "POST");
        publishState = { running: true, pendingChanges: true };
        syncPublishButtonUi();
        showToast(res.message);
        startPublishPolling();
      } catch (err) {
        showToast("Publish error: " + err.message);
      }
    }

    async function syncFromLiveWebsite() {
      if (isConsoleBusy()) { showToast("Another operation is in progress. Please wait..."); return; }
      const btn = document.getElementById("btn-sync-live");
      busyState.syncLive = true;
      if (btn) { btn.disabled = true; btn.textContent = "↻ Syncing..."; }
      syncBusyUi();
      try {
        const res = await apiRequest("/api/sync-from-live", "POST");
        collectionData = {};
        if (typeof res.cloudinaryEnabled === "boolean") {
          cloudinaryEnabled = res.cloudinaryEnabled;
          syncCloudinaryButtonUi();
        }
        await fetchStats();
        await refreshActiveViewFromServer();
        showToast(res.message);
      } catch (err) {
        showToast("Live sync failed: " + err.message);
      } finally {
        busyState.syncLive = false;
        if (btn) { btn.textContent = "↻ Sync Live"; }
        syncBusyUi();
      }
    }

    async function toggleDeploymentTarget() {
      if (!currentUser || currentUser.role !== "super_admin") return;
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); return; }
      const next = deploymentTarget === "prod" ? "test" : "prod";
      await runWithBusy(`SWITCHING TO ${next.toUpperCase()}...`, async () => {
        try {
          const res = await apiRequest("/api/superadmin/deployment", "PUT", { target: next });
          deploymentTarget = res.deploymentTarget;
          syncDeploymentButtonUi();
          showToast(res.message);
          await fetchStats();
          await refreshActiveViewFromServer();
        } catch (err) {
          showToast("Switch failed: " + err.message);
        }
      });
    }

    function syncCloudinaryButtonUi() {
      const btn = document.getElementById("superadmin-cloud-toggle");
      const lbl = document.getElementById("cloud-toggle-label");
      if (!btn || !lbl) return;
      btn.classList.toggle("off", !cloudinaryEnabled);
      lbl.textContent = cloudinaryEnabled ? "CLOUDINARY: ON (AVIF)" : "CLOUDINARY: OFF (LOCAL)";
    }

    async function toggleCloudinaryRender() {
      if (!currentUser || currentUser.role !== "super_admin") return;
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); return; }
      const next = !cloudinaryEnabled;
      await runWithBusy("UPDATING CLOUDINARY MODE...", async () => {
        try {
          const res = await apiRequest("/api/superadmin/cloudinary", "PUT", { enabled: next, autoPublish: true });
          cloudinaryEnabled = Boolean(res.cloudinaryEnabled);
          syncCloudinaryButtonUi();
          if (res.publishStarted) {
            publishState = { running: true, pendingChanges: true };
            syncPublishButtonUi();
            startPublishPolling();
          }
          showToast(res.message);
          await fetchStats();
          await refreshActiveViewFromServer();
        } catch (err) {
          showToast("Toggle failed: " + err.message);
        }
      });
    }

    async function fetchStats() {
      try {
        const stats = await apiRequest("/api/stats");
        document.getElementById("stat-events").textContent = stats.counts.events;
        document.getElementById("stat-members").textContent = stats.counts.members;
        document.getElementById("stat-achievements").textContent = stats.counts.achievements;
        document.getElementById("stat-magazines").textContent = stats.counts.magazines;
        document.getElementById("stat-gallery").textContent = stats.counts.gallery;
        if (stats.counts && typeof stats.counts.ongoingEvents === "number") {
          const ongoingEl = document.getElementById("stat-ongoing");
          if (ongoingEl) ongoingEl.textContent = stats.counts.ongoingEvents;
        } else if (Array.isArray(collectionData.events)) {
          const ongoingEl = document.getElementById("stat-ongoing");
          if (ongoingEl) ongoingEl.textContent = collectionData.events.filter(ev => computeEventStatus(ev) === "ongoing").length;
        }
        if (typeof stats.cloudinaryEnabled === "boolean") {
          cloudinaryEnabled = stats.cloudinaryEnabled;
          syncCloudinaryButtonUi();
        }
        if (stats.deploymentTarget) {
          deploymentTarget = stats.deploymentTarget;
          syncDeploymentButtonUi();
        }
        if (stats.publishState) {
          publishState = stats.publishState;
          syncPublishButtonUi();
          if (publishState.running) startPublishPolling();
        }
        if (currentUser?.role === "super_admin") {
          try {
            const syncSt = await apiRequest("/api/superadmin/sync-prod-to-test", "GET");
            busyState.syncProdToTest = Boolean(syncSt.running);
            syncBusyUi();
            if (syncSt.running) startSyncProdTestPolling();
          } catch {}
        }
      } catch (err) {
        console.error("Failed to load stats:", err);
      }
    }

    async function loadCollection(name) {
      try {
        const res = await apiRequest(`/api/${name}`);
        collectionData[name] = Array.isArray(res) ? res : (res[name] || []);
        renderCurrentTab();
      } catch (err) {
        showToast("Error loading " + name + ": " + err.message);
      }
    }

    function openNavDrawer() {
      const drawer = document.getElementById("nav-drawer");
      const backdrop = document.getElementById("nav-drawer-backdrop");
      const btn = document.getElementById("btn-hamburger-menu");
      if (drawer) {
        drawer.classList.add("open");
        drawer.setAttribute("aria-hidden", "false");
      }
      if (backdrop) backdrop.classList.add("open");
      if (btn) btn.setAttribute("aria-expanded", "true");
    }

    function closeNavDrawer() {
      const drawer = document.getElementById("nav-drawer");
      const backdrop = document.getElementById("nav-drawer-backdrop");
      const btn = document.getElementById("btn-hamburger-menu");
      if (drawer) {
        drawer.classList.remove("open");
        drawer.setAttribute("aria-hidden", "true");
      }
      if (backdrop) backdrop.classList.remove("open");
      if (btn) btn.setAttribute("aria-expanded", "false");
    }

    function toggleNavDrawer() {
      const drawer = document.getElementById("nav-drawer");
      if (drawer && drawer.classList.contains("open")) closeNavDrawer();
      else openNavDrawer();
    }

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeNavDrawer();
    });

    function renderCurrentTabOrSpecial() {
      if (currentTab === "overview") return renderOverviewView();
      if (currentTab === "settings") return renderSettingsView();
      if (currentTab === "account") return renderAccountView();
      renderCurrentTab();
    }

    async function refreshActiveViewFromServer() {
      if (currentTab === "overview") return await renderOverviewView();
      if (currentTab === "settings") return await renderSettingsView();
      if (currentTab === "account") return await renderAccountView();
      return await loadCollection(currentTab);
    }

    function switchTab(tab) {
      currentTab = tab;
      activeFilter = "all";
      searchQuery = "";
      closeNavDrawer();
      document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      const btn = document.getElementById(`tab-btn-${tab}`);
      if (btn) btn.classList.add("active");

      if (tab === "overview") renderOverviewView();
      else if (tab === "settings") renderSettingsView();
      else if (tab === "account") renderAccountView();
      else loadCollection(tab);
    }

    async function renderOverviewView() {
      const box = document.getElementById("app-content");
      box.innerHTML = `
        <div class="section-hud-header">
          <div><div class="section-hud-num">00 // COMMAND OVERVIEW</div><h2 class="section-hud-title">Operations Briefing</h2></div>
        </div>
        <div style="padding:1.5rem; font-family:var(--font-mono); font-size:0.78rem; color:var(--text-muted);">Compiling live telemetry &amp; active operations...</div>
      `;

      let eventsList = collectionData.events || [];
      let membersList = collectionData.members || [];
      let siteCfg = {};
      let healthInfo = null;

      try {
        const [evRes, memRes, cfgRes, healthRes] = await Promise.allSettled([
          apiRequest("/api/events"),
          apiRequest("/api/members"),
          apiRequest("/api/site_config"),
          fetch("/api/health", { cache: "no-store" }).then(r => r.ok ? r.json() : null),
        ]);
        if (evRes.status === "fulfilled") {
          eventsList = Array.isArray(evRes.value) ? evRes.value : (evRes.value?.events || []);
          collectionData.events = eventsList;
        }
        if (memRes.status === "fulfilled") {
          membersList = Array.isArray(memRes.value) ? memRes.value : (memRes.value?.members || []);
          collectionData.members = membersList;
        }
        if (cfgRes.status === "fulfilled" && cfgRes.value) {
          siteCfg = cfgRes.value;
        }
        if (healthRes.status === "fulfilled") {
          healthInfo = healthRes.value;
        }
      } catch {}

      const ongoingEvents = eventsList.filter(ev => computeEventStatus(ev) === "ongoing");
      const upcomingEvents = eventsList
        .filter(ev => computeEventStatus(ev) === "upcoming")
        .sort((a, b) => Number(a.startTime || 0) - Number(b.startTime || 0));
      const pastCount = eventsList.filter(ev => computeEventStatus(ev) === "past").length;

      const ongoingStatEl = document.getElementById("stat-ongoing");
      if (ongoingStatEl) ongoingStatEl.textContent = ongoingEvents.length;

      const rec = siteCfg.recruitment || {};
      const contact = siteCfg.contact || {};
      const isTest = deploymentTarget === "test";
      const liveSiteUrl = isTest ? "https://testenvironmentgcmsit.pages.dev" : "https://greenovationclubmsit.pages.dev";
      const nowYear = new Date().getFullYear();
      const activeMembers = membersList.filter(m => {
        if (!m || m.category === "faculty") return false;
        const end = m.tenureEnd ? new Date(m.tenureEnd) : null;
        return !end || end.getFullYear() >= nowYear;
      });
      const formEnabledEvents = eventsList.filter(ev => ev.hasForm);

      const renderEventDigestCard = (ev, badgeText, isOngoing) => {
        const hasSheet = Boolean(ev.formConfig && ev.formConfig.sheetUrl);
        return `
          <div class="overview-item ${isOngoing ? "live" : ""}">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.65rem; flex-wrap:wrap;">
              <div>
                <span class="card-badge" style="margin-bottom:0.3rem;">${escapeHtml(badgeText)}</span>
                <div style="font-family:var(--font-display); font-size:0.98rem; font-weight:700; color:#fff;">${escapeHtml(ev.title || "Untitled Event")}</div>
              </div>
              <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
                <button type="button" class="btn-sm btn-edit btn-readonly-copy" onclick="openEventDetailView('${escapeHtml(ev.id)}')">Details</button>
                <button type="button" class="btn-sm btn-edit" onclick="openEditModal('events', '${escapeHtml(ev.id)}')">Edit</button>
              </div>
            </div>
            <div style="font-family:var(--font-mono); font-size:0.7rem; color:var(--text-muted);">
              ${escapeHtml(formatEventTiming(ev))} &bull; ${escapeHtml(ev.location || "MSIT Campus")}
            </div>
            <div style="font-family:var(--font-mono); font-size:0.66rem; color:${ev.hasForm ? "var(--valo-green)" : "var(--text-dim)"};">
              ${ev.hasForm ? `Registration Form Active (${hasSheet ? "Google Sheets" : "MongoDB"} &bull; ${(ev.formConfig?.formFields || []).length} fields)` : "No registration form attached"}
            </div>
          </div>
        `;
      };

      const authQ = healthInfo?.authQueue;
      const keepAlive = healthInfo?.keepAlive;

      box.innerHTML = `
        <div class="section-hud-header">
          <div>
            <div class="section-hud-num">00 // COMMAND OVERVIEW</div>
            <h2 class="section-hud-title">Operations Briefing</h2>
          </div>
          <div style="display:flex; gap:0.6rem; flex-wrap:wrap;">
            <button type="button" class="btn-create" onclick="openCreateModal('events')">+ New Event</button>
            <button type="button" class="btn-ghost" onclick="switchTab('settings')">Site Protocol</button>
            <a href="${liveSiteUrl}" target="_blank" rel="noopener noreferrer" class="btn-ghost" style="text-decoration:none;">Open ${isTest ? "Test" : "Prod"} Site &rarr;</a>
          </div>
        </div>

        <div class="overview-status-row">
          <div class="overview-stat-tile" style="border-left-color:${isTest ? "var(--valo-red)" : "var(--valo-green)"};">
            <div class="overview-stat-lbl">Target Deployment</div>
            <div class="overview-stat-val" style="color:${isTest ? "#ff9ca4" : "var(--valo-green)"};">${isTest ? "TEST ENVIRONMENT" : "PRODUCTION LIVE"}</div>
            <div style="font-family:var(--font-mono); font-size:0.68rem; color:var(--text-muted); margin-top:0.25rem;">${escapeHtml(liveSiteUrl)}</div>
          </div>
          <div class="overview-stat-tile" style="border-left-color:${publishState.pendingChanges ? "#facc15" : "var(--valo-green)"};">
            <div class="overview-stat-lbl">Publish Pipeline</div>
            <div class="overview-stat-val" style="color:${publishState.pendingChanges ? "#fde047" : "var(--valo-green)"};">${publishState.running ? "DEPLOYING..." : (publishState.pendingChanges ? "UNPUBLISHED CHANGES" : "SYNCED & CLEAN")}</div>
            <div style="font-family:var(--font-mono); font-size:0.68rem; color:var(--text-muted); margin-top:0.25rem;">${publishState.lastPublishedAt ? `Last publish: ${escapeHtml(new Date(publishState.lastPublishedAt).toLocaleString())}` : "Ready to publish"}</div>
          </div>
          <div class="overview-stat-tile" style="border-left-color:${rec.isOpen ? "var(--valo-green)" : "var(--valo-red)"};">
            <div class="overview-stat-lbl">Recruitment Window</div>
            <div class="overview-stat-val" style="color:${rec.isOpen ? "var(--valo-green)" : "#ff9ca4"};">${rec.isOpen ? "OPEN (ACCEPTING)" : "LOCKED / CLOSED"}</div>
            <div style="font-family:var(--font-mono); font-size:0.68rem; color:var(--text-muted); margin-top:0.25rem;">${rec.isOpen ? `${(rec.formFields || []).length} form field(s) configured` : escapeHtml(rec.heading || "Locked notice active")}</div>
          </div>
          <div class="overview-stat-tile">
            <div class="overview-stat-lbl">Backend Health &amp; Queue</div>
            <div class="overview-stat-val">${healthInfo ? escapeHtml((healthInfo.status || "ok").toUpperCase()) : "ACTIVE"} &bull; DB ${escapeHtml((healthInfo?.database || "connected").toUpperCase())}</div>
            <div style="font-family:var(--font-mono); font-size:0.68rem; color:var(--text-muted); margin-top:0.25rem;">${authQ ? `Auth Queue: ${authQ.active}/${authQ.maxConcurrency} active (${authQ.queued} waiting)` : "CMS Ready"}${keepAlive?.enabled ? " &bull; KeepAlive ON" : ""}</div>
          </div>
        </div>

        <div class="overview-grid">
          <section class="overview-panel">
            <div class="overview-panel-head">
              <div>
                <div class="overview-kicker">LIVE NOW // ACTIVE OPS</div>
                <div class="overview-title">Currently Ongoing Events (${ongoingEvents.length})</div>
              </div>
              <button type="button" class="btn-sm btn-edit" onclick="switchTab('events')">View All (${eventsList.length})</button>
            </div>
            ${ongoingEvents.length
              ? ongoingEvents.map(ev => renderEventDigestCard(ev, "ONGOING NOW", true)).join("")
              : `<div class="overview-item"><div style="font-family:var(--font-mono); font-size:0.75rem; color:var(--text-muted);">No events are running at this exact moment.</div></div>`
            }
          </section>

          <section class="overview-panel">
            <div class="overview-panel-head">
              <div>
                <div class="overview-kicker">UP NEXT // SCHEDULED</div>
                <div class="overview-title">Upcoming Events (${upcomingEvents.length})</div>
              </div>
              <span style="font-family:var(--font-mono); font-size:0.68rem; color:var(--text-dim);">Past: ${pastCount}</span>
            </div>
            ${upcomingEvents.length
              ? upcomingEvents.slice(0, 4).map(ev => renderEventDigestCard(ev, "UPCOMING", false)).join("")
              : `<div class="overview-item"><div style="font-family:var(--font-mono); font-size:0.75rem; color:var(--text-muted);">No upcoming events scheduled yet.</div></div>`
            }
          </section>

          <section class="overview-panel">
            <div class="overview-panel-head">
              <div>
                <div class="overview-kicker">ROSTER &amp; FORMS // SUMMARY</div>
                <div class="overview-title">Active Personnel &amp; Intake Gist</div>
              </div>
              <button type="button" class="btn-sm btn-edit" onclick="switchTab('members')">Personnel (${membersList.length})</button>
            </div>
            <div class="overview-item">
              <div style="font-family:var(--font-mono); font-size:0.72rem; color:var(--text-muted);">
                Active / Current Tenure Members: <strong style="color:#fff;">${activeMembers.length}</strong> &bull; Total Roster: <strong style="color:#fff;">${membersList.length}</strong><br/>
                Events with Registration Forms: <strong style="color:var(--valo-green);">${formEnabledEvents.length}</strong>
              </div>
            </div>
            <div class="overview-item">
              <div style="font-family:var(--font-mono); font-size:0.7rem; color:var(--text-muted); line-height:1.55;">
                <strong style="color:#fff;">Primary Contact:</strong> ${escapeHtml(contact.email || "Not set")}<br/>
                <strong style="color:#fff;">HQ Location:</strong> ${escapeHtml(contact.location || "MSIT Campus")}<br/>
                <strong style="color:#fff;">Active Operator:</strong> ${escapeHtml(currentUser?.email || "")} (${currentUser?.role === "super_admin" ? "SUPER ADMIN" : "ADMIN"})
              </div>
            </div>
          </section>
        </div>
      `;
      syncBusyUi();
    }

    function renderCurrentTab() {
      if (currentTab === "events") renderEventsView();
      if (currentTab === "members") renderMembersView();
      if (currentTab === "achievements") renderAchievementsView();
      if (currentTab === "magazines") renderMagazinesView();
      if (currentTab === "gallery") renderGalleryView();
      syncBusyUi();
    }

    // 1. Events View
    function renderEventsView() {
      const items = (collectionData.events || []).filter(item => {
        const cat = computeEventStatus(item);
        const matchesFilter = activeFilter === "all" || cat === activeFilter;
        const matchesSearch = !searchQuery || (item.title||'').toLowerCase().includes(searchQuery.toLowerCase()) || (item.location||'').toLowerCase().includes(searchQuery.toLowerCase());
        return matchesFilter && matchesSearch;
      });
      document.getElementById("app-content").innerHTML = `
        <div class="section-hud-header">
          <div><div class="section-hud-num">01 // FIELD OPERATIONS</div><h2 class="section-hud-title">Events & Missions</h2></div>
          <button class="btn-create" onclick="openCreateModal('events')">+ Deploy New Event</button>
        </div>
        <div class="toolbar">
          <div class="search-box">
            <span class="search-icon"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg></span>
            <input type="text" class="search-input" placeholder="Search events by title or venue..." value="${escapeHtml(searchQuery)}" oninput="searchQuery=this.value; renderEventsView();" />
          </div>
          <div class="filter-pills">
            <button class="pill ${activeFilter==='all'?'active':''}" onclick="activeFilter='all'; renderEventsView();">All (${collectionData.events?.length||0})</button>
            <button class="pill ${activeFilter==='upcoming'?'active':''}" onclick="activeFilter='upcoming'; renderEventsView();">Upcoming</button>
            <button class="pill ${activeFilter==='ongoing'?'active':''}" onclick="activeFilter='ongoing'; renderEventsView();">Ongoing</button>
            <button class="pill ${activeFilter==='past'?'active':''}" onclick="activeFilter='past'; renderEventsView();">Past</button>
          </div>
        </div>
        <div class="grid-container">
          ${items.map(ev => `
            <div class="item-card">
              <img src="${sanitizeUrl(ev.image, '/images/events/eco_summit.jpg')}" class="card-thumb" onerror="this.src='/images/events/eco_summit.jpg'" />
              <div class="card-tag">// ${escapeHtml(computeEventStatus(ev))} • ${escapeHtml(formatEventTiming(ev))}</div>
              <h3 class="card-title">${escapeHtml(ev.title)}</h3>
              <p class="card-meta">Venue: ${escapeHtml(ev.location || 'MSIT Campus')}</p>
              <p class="card-meta">${escapeHtml(ev.description)}</p>
              <div class="card-footer" style="flex-wrap:wrap; gap:0.5rem;">
                <span class="card-id">ID: ${escapeHtml(ev.id)}</span>
                <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
                  <button class="btn-sm btn-edit btn-readonly-copy" onclick="openEventDetailView('${escapeHtml(ev.id)}')">Details</button>
                  <button class="btn-sm btn-edit" onclick="openEditModal('events', '${escapeHtml(ev.id)}')">Edit</button>
                  <button class="btn-sm btn-delete" onclick="deleteItem('events', '${escapeHtml(ev.id)}')">Delete</button>
                </div>
              </div>
            </div>
          `).join('')}
        </div>`;
    }

    // 2. Members View
    function renderMembersView() {
      const items = (collectionData.members || []).filter(item => {
        const matchesFilter = activeFilter === "all" || item.category === activeFilter;
        const matchesSearch = !searchQuery || (item.name||'').toLowerCase().includes(searchQuery.toLowerCase()) || (item.role || '').toLowerCase().includes(searchQuery.toLowerCase());
        return matchesFilter && matchesSearch;
      });
      document.getElementById("app-content").innerHTML = `
        <div class="section-hud-header">
          <div><div class="section-hud-num">02 // COMMAND STRUCTURE</div><h2 class="section-hud-title">Team & Personnel Roster</h2></div>
          <button class="btn-create" onclick="openCreateModal('members')">+ Add Personnel</button>
        </div>
        <div class="toolbar">
          <div class="search-box">
            <span class="search-icon"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg></span>
            <input type="text" class="search-input" placeholder="Search roster by member name or role..." value="${escapeHtml(searchQuery)}" oninput="searchQuery=this.value; renderMembersView();" />
          </div>
          <div class="filter-pills">
            <button class="pill ${activeFilter==='all'?'active':''}" onclick="activeFilter='all'; renderMembersView();">All (${collectionData.members?.length||0})</button>
            <button class="pill ${activeFilter==='core'?'active':''}" onclick="activeFilter='core'; renderMembersView();">Core</button>
            <button class="pill ${activeFilter==='executive'?'active':''}" onclick="activeFilter='executive'; renderMembersView();">Executive</button>
            <button class="pill ${activeFilter==='advisor'?'active':''}" onclick="activeFilter='advisor'; renderMembersView();">Advisors</button>
            <button class="pill ${activeFilter==='faculty'?'active':''}" onclick="activeFilter='faculty'; renderMembersView();">Faculty</button>
            <button class="pill ${activeFilter==='past'?'active':''}" onclick="activeFilter='past'; renderMembersView();">Past</button>
          </div>
        </div>
        <div class="grid-container">
          ${items.map(m => `
            <div class="item-card">
              <div style="display:flex; gap:1rem; align-items:center;">
                <img src="${sanitizeUrl(m.image, '/images/members/man_buffer.jpg')}" class="card-avatar" onerror="this.src='/images/members/man_buffer.jpg'" />
                <div style="min-width:0;">
                  <div class="card-tag">// ${escapeHtml(m.category)}${m.legacy ? ' • FOUNDER' : ''}</div>
                  <h3 class="card-title" style="margin-bottom:0.2rem;">${escapeHtml(m.name)}</h3>
                  <p style="font-size:0.82rem; color:var(--text-muted);">${escapeHtml(m.role)}</p>
                </div>
              </div>
              <div class="card-id" style="margin-top:0.85rem;">Tenure // ${escapeHtml(m.category === 'faculty' ? 'Faculty' : (m.tenure && typeof m.tenure === 'object' ? `${m.tenure.startDate || '?'} → ${m.tenure.endDate || '?'}` : (m.tenure || 'Current')))}</div>
              <div class="card-footer" style="margin-top:0.85rem;">
                <div style="font-family:var(--font-mono); font-size:0.7rem; display:flex; gap:0.65rem;">
                  ${m.socials?.linkedin ? `<a href="${sanitizeUrl(m.socials.linkedin)}" target="_blank" rel="noopener noreferrer" style="color:var(--valo-green); text-decoration:none;">LINKEDIN ↗</a>` : ''}
                  ${m.socials?.github ? `<a href="${sanitizeUrl(m.socials.github)}" target="_blank" rel="noopener noreferrer" style="color:var(--valo-green); text-decoration:none;">GITHUB ↗</a>` : ''}
                </div>
                <div style="display:flex; gap:0.4rem;">
                  <button class="btn-sm btn-edit" onclick="openEditModal('members', '${escapeHtml(m.id)}')">Edit</button>
                  <button class="btn-sm btn-delete" onclick="deleteItem('members', '${escapeHtml(m.id)}')">Delete</button>
                </div>
              </div>
            </div>
          `).join('')}
        </div>`;
    }

    // 3. Achievements View
    function renderAchievementsView() {
      const items = (collectionData.achievements || []).filter(item =>
        !searchQuery || (item.title||'').toLowerCase().includes(searchQuery.toLowerCase()) || (item.year || '').includes(searchQuery)
      );
      document.getElementById("app-content").innerHTML = `
        <div class="section-hud-header">
          <div><div class="section-hud-num">03 // SECTOR RECORDS</div><h2 class="section-hud-title">Achievements & Milestones</h2></div>
          <button class="btn-create" onclick="openCreateModal('achievements')">+ New Milestone</button>
        </div>
        <div class="toolbar">
          <div class="search-box">
            <span class="search-icon"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg></span>
            <input type="text" class="search-input" placeholder="Search milestones by title or year..." value="${escapeHtml(searchQuery)}" oninput="searchQuery=this.value; renderAchievementsView();" />
          </div>
        </div>
        <div class="grid-container">
          ${items.map(a => `
            <div class="item-card">
              ${a.image ? `<img src="${sanitizeUrl(a.image)}" class="card-thumb" onerror="this.style.display='none'" />` : ''}
              <div class="card-tag">// ${escapeHtml(a.year)} • ${escapeHtml(a.icon || 'Award')}</div>
              <h3 class="card-title">${escapeHtml(a.title)}</h3>
              <p class="card-meta">${escapeHtml(a.description)}</p>
              <div class="card-footer">
                <span class="card-id">${escapeHtml(a.type || 'Single')} Milestone</span>
                <div style="display:flex; gap:0.4rem;">
                  <button class="btn-sm btn-edit" onclick="openEditModal('achievements', '${escapeHtml(a.id)}')">Edit</button>
                  <button class="btn-sm btn-delete" onclick="deleteItem('achievements', '${escapeHtml(a.id)}')">Delete</button>
                </div>
              </div>
            </div>
          `).join('')}
        </div>`;
    }

    // 4. Magazines View
    function renderMagazinesView() {
      const items = (collectionData.magazines || []).filter(item =>
        !searchQuery || (item.title||'').toLowerCase().includes(searchQuery.toLowerCase()) || (item.edition || '').toLowerCase().includes(searchQuery.toLowerCase())
      );
      document.getElementById("app-content").innerHTML = `
        <div class="section-hud-header">
          <div><div class="section-hud-num">04 // PUBLICATIONS ARCHIVE</div><h2 class="section-hud-title">Magazines & Reports</h2></div>
          <button class="btn-create" onclick="openCreateModal('magazines')">+ New Publication</button>
        </div>
        <div class="toolbar">
          <div class="search-box">
            <span class="search-icon"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg></span>
            <input type="text" class="search-input" placeholder="Search publications by title or edition..." value="${escapeHtml(searchQuery)}" oninput="searchQuery=this.value; renderMagazinesView();" />
          </div>
        </div>
        <div class="grid-container">
          ${items.map(m => `
            <div class="item-card">
              <img src="${sanitizeUrl(m.coverImage, '/images/gallery/gallery-11.jpeg')}" class="card-thumb" onerror="this.src='/images/gallery/gallery-11.jpeg'" />
              <div class="card-tag">// ${escapeHtml(m.year)} • ${escapeHtml(m.edition)}</div>
              <h3 class="card-title">${escapeHtml(m.title)}</h3>
              <p class="card-meta">${escapeHtml(m.description || 'Official club report volume.')}</p>
              <div class="card-footer">
                <a href="${sanitizeUrl(m.pdfUrl)}" target="_blank" rel="noopener noreferrer" style="font-family:var(--font-mono); color:var(--valo-green); font-size:0.72rem; text-decoration:none;">PDF EDITION ↗</a>
                <div style="display:flex; gap:0.4rem;">
                  <button class="btn-sm btn-edit" onclick="openEditModal('magazines', '${escapeHtml(m.id)}')">Edit</button>
                  <button class="btn-sm btn-delete" onclick="deleteItem('magazines', '${escapeHtml(m.id)}')">Delete</button>
                </div>
              </div>
            </div>
          `).join('')}
        </div>`;
    }

    // 5. Gallery View
    function renderGalleryView() {
      const list = (collectionData.gallery || []).map(item => typeof item === 'string' ? item : item.image);
      document.getElementById("app-content").innerHTML = `
        <div class="section-hud-header">
          <div><div class="section-hud-num">05 // VISUAL ARCHIVE</div><h2 class="section-hud-title">Gallery Photo Stream (${list.length})</h2></div>
          <div>
            <button class="btn-create" onclick="document.getElementById('gallery-file-input').click()">+ Upload Gallery Photo</button>
            <input type="file" id="gallery-file-input" accept="image/*" style="display:none;" onchange="handleGalleryFileUpload(event)" />
          </div>
        </div>
        <div class="media-grid">
          ${list.map(src => `
            <div class="media-card">
              <img src="${sanitizeUrl(src, '/images/gallery/gallery-01.jpeg')}" class="media-preview" onerror="this.src='/images/gallery/gallery-01.jpeg'" />
              <div class="media-name">${escapeHtml(src.split('/').pop())}</div>
              <div class="media-actions">
                <button class="btn-sm btn-edit btn-readonly-copy" style="flex:1;" onclick="copyToClipboard('${escapeHtml(src)}')">Copy URL</button>
                <button class="btn-sm btn-delete" onclick="deleteGalleryItem('${escapeHtml(src)}')">Delete</button>
              </div>
            </div>
          `).join('')}
        </div>`;
    }

    async function handleGalleryFileUpload(e) {
      const file = e.target.files[0];
      if (!file) return;
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); e.target.value = ""; return; }
      const reader = new FileReader();
      reader.onload = async () => {
        await runWithBusy("UPLOADING GALLERY PHOTO...", async () => {
          try {
            const res = await apiRequest("/api/upload", "POST", { filename: file.name, data: reader.result, target: "gallery" });
            await apiRequest("/api/gallery", "POST", { image: res.url });
            showToast("Photo added to gallery!");
            switchTab("gallery");
            fetchStats();
          } catch (err) {
            showToast("Upload failed: " + err.message);
          } finally {
            e.target.value = "";
          }
        });
      };
      reader.readAsDataURL(file);
    }

    async function deleteGalleryItem(src) {
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); return; }
      if (!confirm("Remove this photo from the gallery stream?")) return;
      await runWithBusy("REMOVING GALLERY PHOTO...", async () => {
        try {
          await apiRequest(`/api/gallery/${encodeURIComponent(src)}`, "DELETE");
          showToast("Photo removed from gallery");
          switchTab("gallery");
          fetchStats();
        } catch (err) {
          showToast("Delete failed: " + err.message);
        }
      });
    }

    const DEFAULT_INTAKE_FIELDS = [
      { id: "full_name", label: "Full Name", type: "text", required: true, placeholder: "Enter your full name", options: [] },
      { id: "email", label: "Email Address", type: "email", required: true, placeholder: "you@example.com", options: [] },
      { id: "phone", label: "Phone / WhatsApp Number", type: "tel", required: true, placeholder: "+91 00000 00000", options: [] },
      { id: "department", label: "Department & Year", type: "text", required: true, placeholder: "e.g. CSE / 2nd Year", options: [] },
      { id: "interests", label: "Primary Domain Interest", type: "checkbox", required: true, placeholder: "", options: ["Renewable Energy", "Waste Mgmt", "Urban Farming", "Policy & Outreach", "Tech R&D"] },
      { id: "intent", label: "Why do you want to join Greenovation?", type: "textarea", required: true, placeholder: "Tell us about your motivation...", options: [] }
    ];
    const formBuilders = { intake: [], event: [] };
    const builderContainers = { intake: "intake-builder-list", event: "event-builder-list" };
    const DEFAULT_EVENT_FIELDS = [
      { id: "full_name", label: "Full Name", type: "text", required: true, placeholder: "Participant full name", options: [] },
      { id: "email", label: "Email Address", type: "email", required: true, placeholder: "participant@example.com", options: [] },
      { id: "phone", label: "Phone / WhatsApp Number", type: "tel", required: true, placeholder: "+91 00000 00000", options: [] },
      { id: "college_dept", label: "College / Department / Year", type: "text", required: true, placeholder: "e.g. MSIT / CSE 2nd Year", options: [] }
    ];

    const APPS_SCRIPT_TEMPLATE = `function doPost(e) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  var data = JSON.parse(e.postData.contents);
  var answers = data.answers || {};
  var keys = (data.headers && data.headers.length) ? data.headers : Object.keys(answers);
  if (sheet.getLastRow() === 0 || sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0].every(function(c) { return !String(c || "").trim(); })) {
    var headerRow = ["Submitted At", "IP Address", "Country", "Location", "Browser", "Source"].concat(keys);
    sheet.getRange(1, 1, 1, headerRow.length).setValues([headerRow]);
    try {
      var headerRange = sheet.getRange(1, 1, 1, headerRow.length);
      headerRange
        .setBackground("#14532d")
        .setFontColor("#ffffff")
        .setFontWeight("bold")
        .setVerticalAlignment("middle")
        .setWrap(true);
      sheet.setRowHeight(1, 32);
      sheet.setFrozenRows(1);
    } catch (err) {}
  }
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var row = headers.map(function(h) {
    if (h === "Submitted At") return data.submittedAt || new Date().toISOString();
    if (h === "IP Address") return data.ip || "";
    if (h === "Country") return data.country || "";
    if (h === "Location") return data.location || "";
    if (h === "Browser") return data.browser || "";
    if (h === "Source") return data.source || "";
    var val = answers[h];
    return Array.isArray(val) ? val.join(", ") : (val || "");
  });
  sheet.appendRow(row);
  return ContentService.createTextOutput(JSON.stringify({ success: true })).setMimeType(ContentService.MimeType.JSON);
}`;

    function copyAppsScriptCode() {
      navigator.clipboard.writeText(APPS_SCRIPT_TEMPLATE);
      showToast("Apps Script copied! In your Sheet: Extensions -> Apps Script -> Deploy as Web App (Anyone).");
    }

    async function loadSheetsHint(targetElId) {
      const el = document.getElementById(targetElId);
      if (!el) return;
      let saConfigured = false;
      let clientEmail = "";
      try {
        const res = await apiRequest("/api/sheets/status");
        saConfigured = Boolean(res.configured);
        clientEmail = res.clientEmail || "";
      } catch {}

      el.innerHTML = saConfigured
        ? `<span style="color:var(--valo-green);">&#10003; Service Account ready:</span> share Sheet with <strong style="color:#fff;">${escapeHtml(clientEmail)}</strong> — OR paste a zero-credentials <strong>Apps Script Web App URL</strong>. <button type="button" class="btn-sm btn-edit btn-readonly-copy" style="margin-left:0.35rem; padding:0.15rem 0.5rem; font-size:0.62rem;" onclick="copyAppsScriptCode()">Copy Apps Script</button>`
        : `Zero-credentials Google Sheets: in your Sheet open <strong>Extensions &rarr; Apps Script</strong>, <button type="button" class="btn-sm btn-edit btn-readonly-copy" style="padding:0.15rem 0.5rem; font-size:0.62rem;" onclick="copyAppsScriptCode()">Copy Apps Script</button>, Deploy as Web App (<strong>Anyone</strong>), and paste the <code>script.google.com/macros/s/.../exec</code> URL above. Leave blank for MongoDB.`;
    }

    function uploadBuilderImage(e, scope, idx, optionKey = null) {
      const file = e.target.files[0];
      if (!file) return;
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); e.target.value = ""; return; }
      const reader = new FileReader();
      reader.onload = async () => {
        await runWithBusy("UPLOADING FORM IMAGE...", async () => {
          try {
            const res = await apiRequest("/api/upload", "POST", { filename: file.name, data: reader.result, target: "forms" });
            const item = formBuilders[scope]?.[idx];
            if (item) {
              if (optionKey !== null) {
                item.optionImages = { ...(item.optionImages || {}), [optionKey]: res.url };
              } else {
                item.image = res.url;
              }
              renderFormBuilderList(scope);
            }
            showToast(`Uploaded ${res.url}`);
          } catch (err) {
            showToast("Upload failed: " + err.message);
          } finally {
            e.target.value = "";
          }
        });
      };
      reader.readAsDataURL(file);
    }

    function clearBuilderImage(scope, idx, optionKey = null) {
      const item = formBuilders[scope]?.[idx];
      if (!item) return;
      if (optionKey !== null && item.optionImages) {
        delete item.optionImages[optionKey];
      } else {
        item.image = "";
      }
      renderFormBuilderList(scope);
    }

    function renderFormBuilderList(scope = "intake") {
      const box = document.getElementById(builderContainers[scope]);
      if (!box) return;
      const list = formBuilders[scope] || [];
      if (!list.length) {
        box.innerHTML = `<div style="padding:1rem; border:1px dashed rgba(255,255,255,0.2); color:var(--text-muted); font-size:0.82rem; text-align:center;">No questions or polls yet. Click "+ Add Question / Poll" to build your form.</div>`;
        return;
      }
      box.innerHTML = list.map((q, idx) => {
        const hasOpts = ["select", "radio", "checkbox", "poll"].includes(q.type);
        const hasMaxSel = ["radio", "checkbox", "poll"].includes(q.type);
        const supportsOptImgs = ["radio", "checkbox", "poll"].includes(q.type);
        const maxSelVal = q.maxSelections ? (q.exactSelections ? `${q.maxSelections}.0` : String(q.maxSelections)) : (q.type === "checkbox" ? "" : "1");
        const qImgId = `qimg-${scope}-${idx}`;
        const optsList = Array.isArray(q.options) ? q.options : [];
        const optionsBuilderHtml = hasOpts ? `
          <div style="margin-top:0.25rem; padding:0.6rem; background:rgba(15,25,35,0.65); border:1px solid rgba(255,255,255,0.08);">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.45rem;">
              <span style="font-family:var(--font-mono); font-size:0.64rem; color:var(--text-muted); text-transform:uppercase;">Options (${optsList.length})</span>
              <button type="button" class="btn-sm btn-edit" style="padding:0.2rem 0.6rem; font-size:0.64rem;" onclick="addBuilderOption('${scope}', ${idx})">+ Add Option</button>
            </div>
            ${optsList.length === 0 ? `<div style="font-size:0.74rem; color:var(--text-dim); padding:0.35rem 0;">No options yet. Click "+ Add Option" to add one.</div>` : ''}
            ${optsList.map((opt, oIdx) => {
              const optImg = supportsOptImgs ? ((q.optionImages || {})[opt] || "") : "";
              const oInputId = `oimg-${scope}-${idx}-${oIdx}`;
              return `
                <div style="display:flex; align-items:center; gap:0.45rem; margin-bottom:0.4rem;">
                  <span style="font-family:var(--font-mono); font-size:0.66rem; color:var(--valo-green); width:20px; text-align:center; flex-shrink:0;">${oIdx + 1}.</span>
                  <input class="form-control" style="flex:1; padding:0.42rem 0.6rem; font-size:0.8rem;" placeholder="Option ${oIdx + 1}" value="${escapeHtml(opt)}" oninput="updateBuilderOption('${scope}', ${idx}, ${oIdx}, this.value)" required />
                  ${supportsOptImgs ? `
                    ${optImg ? `<img src="${sanitizeUrl(optImg)}" style="width:28px; height:28px; object-fit:cover; border:1px solid rgba(22,255,141,0.4); flex-shrink:0;" />` : ''}
                    <input type="file" id="${oInputId}" accept="image/*" style="display:none;" onchange="uploadBuilderImage(event, '${scope}', ${idx}, ${JSON.stringify(opt).replace(/"/g, '&quot;')})" />
                    <button type="button" class="btn-sm btn-edit" style="padding:0.28rem 0.5rem; font-size:0.62rem; flex-shrink:0;" onclick="document.getElementById('${oInputId}').click()">${optImg ? 'Img' : '+ Img'}</button>
                    ${optImg ? `<button type="button" class="btn-sm btn-delete" style="padding:0.28rem 0.45rem; font-size:0.62rem; flex-shrink:0;" title="Remove image" onclick="clearBuilderImage('${scope}', ${idx}, ${JSON.stringify(opt).replace(/"/g, '&quot;')})">✕ Img</button>` : ''}
                  ` : ''}
                  <button type="button" class="btn-sm btn-delete" style="padding:0.28rem 0.5rem; font-size:0.68rem; flex-shrink:0;" title="Remove option" onclick="removeBuilderOption('${scope}', ${idx}, ${oIdx})">&times;</button>
                </div>`;
            }).join('')}
          </div>
        ` : `<input class="form-control" placeholder="Hint / placeholder text (optional)" value="${escapeHtml(q.placeholder || '')}" oninput="updateBuilderField('${scope}', ${idx}, 'placeholder', this.value)" />`;

        return `
          <div style="padding:0.95rem; background:var(--valo-bg-deep); border:1px solid rgba(22,255,141,0.25); margin-bottom:0.75rem;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; margin-bottom:0.65rem; flex-wrap:wrap;">
              <span style="font-family:var(--font-mono); font-size:0.68rem; color:var(--valo-green); letter-spacing:0.14em;">${q.type === 'poll' ? 'POLL' : 'QUESTION'} 0${idx + 1}</span>
              <div style="display:flex; gap:0.35rem; align-items:center;">
                <label style="display:flex; align-items:center; gap:0.3rem; font-family:var(--font-mono); font-size:0.68rem; color:var(--text-muted); cursor:pointer; margin-right:0.4rem;">
                  <input type="checkbox" ${q.required ? 'checked' : ''} onchange="updateBuilderField('${scope}', ${idx}, 'required', this.checked)" style="accent-color:var(--valo-green);" />
                  Required
                </label>
                <button type="button" class="btn-sm btn-edit" onclick="moveBuilderField('${scope}', ${idx}, -1)" ${idx === 0 ? 'disabled' : ''}>&uarr;</button>
                <button type="button" class="btn-sm btn-edit" onclick="moveBuilderField('${scope}', ${idx}, 1)" ${idx === list.length - 1 ? 'disabled' : ''}>&darr;</button>
                <button type="button" class="btn-sm btn-delete" onclick="removeBuilderField('${scope}', ${idx})">Remove</button>
              </div>
            </div>
            <div style="display:grid; grid-template-columns:2fr 1fr; gap:0.6rem; margin-bottom:0.55rem;">
              <input class="form-control" placeholder="${q.type === 'poll' ? 'Poll question (e.g. Preferred workshop slot?)' : 'Question label (e.g. Full Name)'}" value="${escapeHtml(q.label || '')}" oninput="updateBuilderField('${scope}', ${idx}, 'label', this.value)" required />
              <select class="form-control" onchange="changeBuilderFieldType('${scope}', ${idx}, this.value);">
                <option value="text" ${q.type==='text'?'selected':''}>Short Answer</option>
                <option value="email" ${q.type==='email'?'selected':''}>Email</option>
                <option value="tel" ${q.type==='tel'?'selected':''}>Phone Number</option>
                <option value="textarea" ${q.type==='textarea'?'selected':''}>Paragraph</option>
                <option value="select" ${q.type==='select'?'selected':''}>Dropdown</option>
                <option value="radio" ${q.type==='radio'?'selected':''}>Multiple Choice</option>
                <option value="checkbox" ${q.type==='checkbox'?'selected':''}>Checkboxes</option>
                <option value="poll" ${q.type==='poll'?'selected':''}>Poll (Live Voting)</option>
              </select>
            </div>
            ${optionsBuilderHtml}
            ${hasMaxSel ? `
              <div style="display:flex; align-items:center; justify-content:space-between; gap:0.75rem; margin-top:0.55rem; padding:0.5rem 0.65rem; background:rgba(15,25,35,0.65); border:1px solid rgba(22,255,141,0.16); flex-wrap:wrap;">
                <label style="font-family:var(--font-mono); font-size:0.66rem; color:var(--valo-green); text-transform:uppercase; letter-spacing:0.08em;">
                  Max Options User Can Choose
                  <span style="display:block; color:var(--text-dim); font-size:0.6rem; text-transform:none; letter-spacing:0;">${q.type === 'checkbox' ? 'Blank = any, 2 = up to 2, 2.0 = exactly 2' : '1 = single, 2 = up to 2, 2.0 = exactly 2'}</span>
                </label>
                <input type="text" inputmode="decimal" class="form-control" style="width:96px; padding:0.35rem 0.55rem; font-size:0.8rem;" placeholder="${q.type === 'checkbox' ? 'Any' : '1'}" value="${escapeHtml(maxSelVal)}" oninput="updateBuilderField('${scope}', ${idx}, 'maxSelections', this.value)" />
              </div>
            ` : ''}
            <div style="display:flex; align-items:center; justify-content:space-between; gap:0.5rem; margin-top:0.55rem; font-size:0.74rem;">
              <div style="display:flex; align-items:center; gap:0.5rem; overflow:hidden;">
                ${q.image ? `<img src="${sanitizeUrl(q.image)}" style="width:32px; height:32px; object-fit:cover; border:1px solid rgba(22,255,141,0.4);" />` : ''}
                <span style="font-family:var(--font-mono); font-size:0.66rem; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${q.image ? escapeHtml(q.image) : 'No question image'}</span>
              </div>
              <div style="display:flex; gap:0.35rem; flex-shrink:0;">
                <input type="file" id="${qImgId}" accept="image/*" style="display:none;" onchange="uploadBuilderImage(event, '${scope}', ${idx})" />
                <button type="button" class="btn-sm btn-edit" style="padding:0.2rem 0.55rem; font-size:0.64rem;" onclick="document.getElementById('${qImgId}').click()">${q.image ? 'Change Image' : '+ Question Image'}</button>
                ${q.image ? `<button type="button" class="btn-sm btn-delete" style="padding:0.2rem 0.45rem; font-size:0.64rem;" onclick="clearBuilderImage('${scope}', ${idx})">&times;</button>` : ''}
              </div>
            </div>
          </div>`;
      }).join('');
      syncBusyUi();
    }

    function addBuilderField(scope = "intake") {
      if (!formBuilders[scope]) formBuilders[scope] = [];
      formBuilders[scope].push({
        id: `q_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        label: "Untitled Question",
        type: "text",
        required: false,
        maxSelections: null,
        placeholder: "",
        image: "",
        options: [],
        optionImages: {}
      });
      renderFormBuilderList(scope);
    }

    function addBuilderOption(scope, idx) {
      const item = formBuilders[scope]?.[idx];
      if (!item) return;
      if (!Array.isArray(item.options)) item.options = [];
      item.options.push(`Option ${item.options.length + 1}`);
      renderFormBuilderList(scope);
    }

    function updateBuilderOption(scope, idx, oIdx, val) {
      const item = formBuilders[scope]?.[idx];
      if (!item || !Array.isArray(item.options)) return;
      const oldVal = item.options[oIdx];
      item.options[oIdx] = val;
      if (item.optionImages && oldVal && oldVal !== val && item.optionImages[oldVal]) {
        item.optionImages[val] = item.optionImages[oldVal];
        delete item.optionImages[oldVal];
      }
    }

    function removeBuilderOption(scope, idx, oIdx) {
      const item = formBuilders[scope]?.[idx];
      if (!item || !Array.isArray(item.options)) return;
      const removed = item.options.splice(oIdx, 1)[0];
      if (item.optionImages && removed) {
        delete item.optionImages[removed];
      }
      renderFormBuilderList(scope);
    }

    function changeBuilderFieldType(scope, idx, newType) {
      const list = formBuilders[scope];
      if (!list || !list[idx]) return;
      const prevType = list[idx].type;
      list[idx].type = newType;
      if (["select", "radio", "checkbox", "poll"].includes(newType)) {
        if (!Array.isArray(list[idx].options) || list[idx].options.length === 0) {
          list[idx].options = ["Option 1", "Option 2"];
        }
      }
      if (newType === "radio" || newType === "poll") {
        if (!list[idx].maxSelections) list[idx].maxSelections = 1;
      } else if (newType === "checkbox") {
        if ((prevType === "radio" || prevType === "poll") && list[idx].maxSelections === 1) {
          list[idx].maxSelections = null;
        }
      } else {
        list[idx].maxSelections = null;
      }
      renderFormBuilderList(scope);
    }

    function removeBuilderField(scope, idx) {
      formBuilders[scope].splice(idx, 1);
      renderFormBuilderList(scope);
    }

    function moveBuilderField(scope, idx, delta) {
      const list = formBuilders[scope];
      const next = idx + delta;
      if (next < 0 || next >= list.length) return;
      const tmp = list[idx];
      list[idx] = list[next];
      list[next] = tmp;
      renderFormBuilderList(scope);
    }

    function updateBuilderField(scope, idx, prop, val) {
      const list = formBuilders[scope];
      if (!list || !list[idx]) return;
      if (prop === "options") {
        list[idx].options = String(val || "").split(",").map(s => s.trim()).filter(Boolean);
      } else if (prop === "maxSelections") {
        const raw = String(val ?? "").trim();
        if (!raw) {
          list[idx].maxSelections = null;
          list[idx].exactSelections = false;
        } else {
          const isExact = /^\d+\.0+$/.test(raw);
          const parsed = parseInt(raw, 10);
          list[idx].maxSelections = Number.isFinite(parsed) && parsed > 0 ? Math.min(30, parsed) : null;
          list[idx].exactSelections = Boolean(list[idx].maxSelections && isExact);
        }
      } else {
        list[idx][prop] = val;
      }
    }

    function toggleIntakeBuilderMode(isOpen) {
      const lockedBox = document.getElementById("intake-locked-fields");
      const builderBox = document.getElementById("intake-builder-fields");
      if (lockedBox) lockedBox.style.display = isOpen ? "none" : "block";
      if (builderBox) builderBox.style.display = isOpen ? "block" : "none";
      if (isOpen && formBuilders.intake.length === 0) {
        formBuilders.intake = DEFAULT_INTAKE_FIELDS.map(f => ({ ...f, options: [...(f.options || [])] }));
        renderFormBuilderList("intake");
      }
    }

    function toggleEventFormBuilder(enabled) {
      const box = document.getElementById("event-form-builder-fields");
      if (box) box.style.display = enabled ? "block" : "none";
      if (enabled && formBuilders.event.length === 0) {
        formBuilders.event = DEFAULT_EVENT_FIELDS.map(f => ({ ...f, options: [...(f.options || [])] }));
        renderFormBuilderList("event");
      }
      if (enabled) loadSheetsHint("event-sheets-hint");
    }

    async function loadEventSubmissions(eventId, targetBoxId = "event-submissions-list") {
      const box = document.getElementById(targetBoxId);
      if (!box || !eventId) return;
      box.innerHTML = `<div style="font-size:0.8rem; color:var(--text-muted);">Loading event responses &amp; telemetry...</div>`;
      try {
        const res = await apiRequest(`/api/events/${encodeURIComponent(eventId)}/submissions`);
        const subs = res.submissions || [];
        const logs = res.telemetryLogs || [];
        if (!subs.length && !logs.length) {
          box.innerHTML = `<div style="font-size:0.8rem; color:var(--text-muted);">No submissions or Sheet telemetry logs recorded yet.</div>`;
          return;
        }
        const subsHtml = subs.map(s => `
          <div style="padding:0.85rem 1rem; background:var(--valo-bg-deep); border:1px solid rgba(22,255,141,0.22); margin-bottom:0.6rem;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; margin-bottom:0.45rem; flex-wrap:wrap;">
              <div style="font-family:var(--font-mono); font-size:0.68rem; color:var(--valo-green);">
                ${escapeHtml(s.submittedAt || '')} &bull; IP: ${escapeHtml(s.ip || 'unknown')} &bull; Storage: MongoDB
              </div>
              <button type="button" class="btn-sm btn-delete" onclick="deleteEventSubmission('${escapeHtml(eventId)}', '${escapeHtml(s.id)}', '${targetBoxId}')">Delete</button>
            </div>
            <div style="font-family:var(--font-mono); font-size:0.68rem; color:var(--text-muted); margin-bottom:0.45rem; word-break:break-all;">
              Country: ${escapeHtml(s.country || 'Unknown')} &bull; Location: ${escapeHtml(s.location || 'Unknown')} &bull; Browser: ${escapeHtml(s.browser || 'Unknown')}<br/>
              Source: ${escapeHtml(s.source || 'direct')}
            </div>
            <div style="font-size:0.82rem; display:grid; gap:0.25rem;">
              ${Object.entries(s.answers || {}).map(([k, v]) => `<div><strong style="color:var(--text-muted);">${escapeHtml(k)}:</strong> ${escapeHtml(Array.isArray(v) ? v.join(', ') : v)}</div>`).join('')}
            </div>
          </div>
        `).join('');
        const logsHtml = logs.map(l => `
          <div style="padding:0.75rem 1rem; background:rgba(15,25,35,0.65); border:1px solid rgba(255,255,255,0.1); margin-bottom:0.5rem;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; flex-wrap:wrap;">
              <div style="font-family:var(--font-mono); font-size:0.68rem; color:var(--valo-green);">
                ${escapeHtml(l.submittedAt || '')} &bull; IP: ${escapeHtml(l.ip || 'unknown')} &bull; Destination: ${escapeHtml((l.storage || 'google_sheets').toUpperCase())}
              </div>
              <button type="button" class="btn-sm btn-delete" onclick="deleteEventSubmission('${escapeHtml(eventId)}', '${escapeHtml(l.id)}', '${targetBoxId}')">Delete</button>
            </div>
            <div style="font-family:var(--font-mono); font-size:0.68rem; color:var(--text-muted); margin-top:0.3rem; word-break:break-all;">
              Country: ${escapeHtml(l.country || 'Unknown')} &bull; Location: ${escapeHtml(l.location || 'Unknown')} &bull; Browser: ${escapeHtml(l.browser || 'Unknown')}<br/>
              Source: ${escapeHtml(l.source || 'direct')} (Answers stored directly in Google Sheets)
            </div>
          </div>
        `).join('');
        box.innerHTML = subsHtml + logsHtml;
        syncBusyUi();
      } catch (err) {
        box.innerHTML = `<div style="font-size:0.8rem; color:#ff8a93;">Failed to load: ${escapeHtml(err.message)}</div>`;
      }
    }

    async function deleteEventSubmission(eventId, subId, targetBoxId = "event-submissions-list") {
      if (!confirm("Delete this event record?")) return;
      try {
        await apiRequest(`/api/events/${encodeURIComponent(eventId)}/submissions/${encodeURIComponent(subId)}`, "DELETE");
        showToast("Event record deleted");
        loadEventSubmissions(eventId, targetBoxId);
      } catch (err) {
        showToast("Delete failed: " + err.message);
      }
    }

    async function openEventDetailView(id) {
      const ev = (collectionData.events || []).find(i => i.id === id);
      if (!ev) { showToast("Event not found"); return; }
      const cfg = ev.formConfig || {};
      const fields = cfg.formFields || [];
      const status = computeEventStatus(ev);
      const hasSheet = Boolean(cfg.sheetUrl && cfg.sheetUrl.trim());
      document.getElementById("app-content").innerHTML = `
        <div class="settings-panel">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:1rem; flex-wrap:wrap; margin-bottom:1.5rem;">
            <button type="button" class="btn-ghost" onclick="renderEventsView()">&larr; Back to Events</button>
            <div style="display:flex; gap:0.5rem;">
              <button type="button" class="btn-sm btn-edit" onclick="openEditModal('events', '${escapeHtml(ev.id)}')">Edit Event</button>
              <button type="button" class="btn-sm btn-delete" onclick="deleteItem('events', '${escapeHtml(ev.id)}')">Delete</button>
            </div>
          </div>

          <div style="display:grid; grid-template-columns:220px 1fr; gap:1.5rem; margin-bottom:2rem; align-items:start;">
            <img src="${sanitizeUrl(ev.image, '/images/events/eco_summit.jpg')}" style="width:100%; aspect-ratio:4/5; object-fit:cover; border:1px solid rgba(22,255,141,0.3);" onerror="this.src='/images/events/eco_summit.jpg'" />
            <div>
              <div class="card-tag" style="margin-bottom:0.5rem;">// ${escapeHtml(status)} &bull; ID: ${escapeHtml(ev.id)}</div>
              <h2 style="font-size:1.75rem; font-weight:700; text-transform:uppercase; margin-bottom:0.6rem;">${escapeHtml(ev.title)}</h2>
              <p style="font-family:var(--font-mono); font-size:0.78rem; color:var(--valo-green); margin-bottom:0.4rem;">Timing: ${escapeHtml(formatEventTiming(ev))}</p>
              <p style="font-family:var(--font-mono); font-size:0.78rem; color:var(--text-muted); margin-bottom:0.9rem;">Venue: ${escapeHtml(ev.location || 'MSIT Campus')}</p>
              <p style="font-size:0.88rem; color:#fff; margin-bottom:0.75rem;">${escapeHtml(ev.description || '')}</p>
              <p style="font-size:0.82rem; color:var(--text-muted); white-space:pre-line;">${escapeHtml(ev.longDescription || '')}</p>
            </div>
          </div>

          <div style="padding:1.25rem; background:var(--valo-bg-deep); border:1px solid rgba(22,255,141,0.25); margin-bottom:1.75rem;">
            <div class="form-label" style="margin-bottom:0.65rem;">Registration Form &amp; Destination Telemetry</div>
            <div style="font-size:0.84rem; display:grid; gap:0.35rem; margin-bottom:0.85rem;">
              <div><strong>Form Enabled:</strong> ${ev.hasForm ? '<span style="color:var(--valo-green);">YES</span>' : 'NO'}</div>
              ${ev.hasForm ? `
                <div><strong>Form Heading:</strong> ${escapeHtml(cfg.heading || ev.title)}</div>
                ${cfg.notice ? `<div><strong>Notice:</strong> ${escapeHtml(cfg.notice)}</div>` : ''}
                <div><strong>Submission Storage:</strong> ${hasSheet ? `<span style="color:var(--valo-green);">Google Sheets / Apps Script</span> (with IP Address &amp; Source columns)` : 'MongoDB (event_submissions)'}</div>
                ${hasSheet ? `<div style="font-family:var(--font-mono); font-size:0.72rem; color:var(--text-muted); word-break:break-all;">Destination URL (hidden on frontend): ${escapeHtml(cfg.sheetUrl)}</div>` : ''}
                <div><strong>IP Submission Limit:</strong> ${cfg.oneSubmissionPerIp ? '<span style="color:var(--valo-green);">1 Submission / IP</span>' : 'Unlimited'} &bull; <strong>VPN / Proxy Blocker:</strong> ${cfg.blockVpn ? '<span style="color:var(--valo-green);">ACTIVE</span>' : 'OFF'}</div>
                <div><strong>Questions &amp; Polls (${fields.length}):</strong> ${fields.map(q => `${escapeHtml(q.label)} [${escapeHtml(q.type)}${q.maxSelections ? `, max ${q.maxSelections}` : ''}]`).join(', ') || 'None'}</div>
              ` : ''}
            </div>
          </div>

          <div>
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.85rem;">
              <h3 style="font-family:var(--font-mono); font-size:0.84rem; letter-spacing:0.16em; color:var(--valo-green); text-transform:uppercase;">Submissions &amp; Origin Telemetry (IP &amp; Source)</h3>
              <button type="button" class="btn-sm btn-edit btn-readonly-copy" onclick="loadEventSubmissions('${escapeHtml(ev.id)}', 'event-detail-submissions')">Refresh</button>
            </div>
            <div id="event-detail-submissions"></div>
          </div>
        </div>`;
      syncBusyUi();
      await loadEventSubmissions(ev.id, "event-detail-submissions");
    }

    async function loadRecruitmentSubmissions() {
      const box = document.getElementById("recruitment-submissions-list");
      if (!box) return;
      box.innerHTML = `<div style="font-size:0.8rem; color:var(--text-muted);">Loading responses...</div>`;
      try {
        const res = await apiRequest("/api/recruitment/submissions");
        const list = res.submissions || [];
        const logs = res.telemetryLogs || [];
        if (!list.length && !logs.length) {
          box.innerHTML = `<div style="font-size:0.8rem; color:var(--text-muted);">No applications recorded yet.</div>`;
          return;
        }
        box.innerHTML = list.map(s => `
          <div style="padding:0.75rem 0.9rem; background:var(--valo-bg-deep); border:1px solid rgba(255,255,255,0.08); margin-bottom:0.5rem;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; margin-bottom:0.35rem; flex-wrap:wrap;">
              <span style="font-family:var(--font-mono); font-size:0.68rem; color:var(--valo-green);">${escapeHtml(s.submittedAt || '')} &bull; IP: ${escapeHtml(s.ip || 'unknown')}</span>
              <button type="button" class="btn-sm btn-delete" onclick="deleteRecruitmentSubmission('${escapeHtml(s.id)}')">Delete</button>
            </div>
            <div style="font-family:var(--font-mono); font-size:0.66rem; color:var(--text-muted); margin-bottom:0.35rem; word-break:break-all;">Source: ${escapeHtml(s.source || 'direct')}</div>
            <div style="font-size:0.8rem; display:grid; gap:0.25rem;">
              ${Object.entries(s.answers || {}).map(([k, v]) => `<div><strong style="color:var(--text-muted);">${escapeHtml(k)}:</strong> ${escapeHtml(Array.isArray(v) ? v.join(', ') : v)}</div>`).join('')}
            </div>
          </div>
        `).join('') + logs.map(l => `
          <div style="padding:0.75rem 0.9rem; background:rgba(15,25,35,0.65); border:1px solid rgba(255,255,255,0.08); margin-bottom:0.5rem;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; flex-wrap:wrap;">
              <div style="font-family:var(--font-mono); font-size:0.68rem; color:var(--valo-green);">${escapeHtml(l.submittedAt || '')} &bull; IP: ${escapeHtml(l.ip || 'unknown')} &bull; Destination: ${escapeHtml((l.storage || 'google_sheets').toUpperCase())}</div>
              <button type="button" class="btn-sm btn-delete" onclick="deleteRecruitmentSubmission('${escapeHtml(l.id)}')">Delete</button>
            </div>
            <div style="font-family:var(--font-mono); font-size:0.66rem; color:var(--text-muted); margin-top:0.25rem; word-break:break-all;">Source: ${escapeHtml(l.source || 'direct')} (Answers in Google Sheets)</div>
          </div>
        `).join('');
        syncBusyUi();
      } catch (err) {
        box.innerHTML = `<div style="font-size:0.8rem; color:#ff8a93;">Failed to load: ${escapeHtml(err.message)}</div>`;
      }
    }

    async function deleteRecruitmentSubmission(id) {
      if (!confirm("Delete this application response?")) return;
      try {
        await apiRequest(`/api/recruitment/submissions/${encodeURIComponent(id)}`, "DELETE");
        showToast("Response deleted");
        loadRecruitmentSubmissions();
      } catch (err) {
        showToast("Delete failed: " + err.message);
      }
    }

    // 6. Site Settings View
    async function renderSettingsView() {
      try {
        const config = await apiRequest("/api/site_config");
        const r = config.recruitment || {};
        const c = config.contact || {};
        formBuilders.intake = Array.isArray(r.formFields) && r.formFields.length
          ? r.formFields.map(f => ({ ...f, options: [...(f.options || [])] }))
          : (r.isOpen ? DEFAULT_INTAKE_FIELDS.map(f => ({ ...f, options: [...(f.options || [])] })) : []);

        document.getElementById("app-content").innerHTML = `
          <div class="settings-panel">
            <div style="margin-bottom:2rem; border-bottom:1px solid rgba(22,255,141,0.2); padding-bottom:1.1rem;">
              <span class="badge-tactical" style="margin-bottom:0.75rem;"><span class="pulse-dot"></span><span>GLOBAL PROTOCOL</span></span>
              <h2 style="font-size:1.55rem; font-weight:700; text-transform:uppercase;">Site Settings & Recruitment Protocol</h2>
              <p style="color:var(--text-muted); font-size:0.85rem; margin-top:0.35rem;">Manage intake window status, custom application form, and official communication relays in real-time.</p>
            </div>

            <form onsubmit="handleSaveSettingsSection(event, 'recruitment')" style="padding:1.35rem; background:rgba(15,25,35,0.55); border:1px solid rgba(22,255,141,0.22); margin-bottom:1.75rem;">
              <h3 style="font-family:var(--font-mono); font-size:0.82rem; letter-spacing:0.18em; color:var(--valo-green); text-transform:uppercase; margin-bottom:1rem;">01 // Personnel Intake Protocol</h3>
              <div class="form-group" style="display:flex; align-items:center; gap:0.85rem; background:var(--valo-bg-deep); padding:1rem; border:1px solid rgba(22,255,141,0.22);">
                <input type="checkbox" id="set-isOpen" ${r.isOpen ? 'checked' : ''} onchange="toggleIntakeBuilderMode(this.checked)" style="width:20px; height:20px; accent-color:var(--valo-green);" />
                <div>
                  <label for="set-isOpen" style="font-weight:700; font-size:0.92rem; cursor:pointer; text-transform:uppercase;">Recruitment Window Open</label>
                  <p style="font-size:0.78rem; color:var(--text-muted);">Check to build and deploy an open application form directly on the site. Uncheck to display the locked window.</p>
                </div>
              </div>

              <div id="intake-locked-fields" style="display:${r.isOpen ? 'none' : 'block'};">
                <div class="form-group"><label class="form-label">Locked Overlay Badge Text</label><input id="set-badge" class="form-control" value="${escapeHtml(r.badge || '')}" /></div>
                <div class="form-group"><label class="form-label">Locked Overlay Heading</label><input id="set-heading" class="form-control" value="${escapeHtml(r.heading || '')}" /></div>
                <div class="form-group"><label class="form-label">Locked Overlay Notice</label><textarea id="set-notice" class="form-control">${escapeHtml(r.notice || '')}</textarea></div>
              </div>

              <div id="intake-builder-fields" style="display:${r.isOpen ? 'block' : 'none'};">
                <div class="form-group"><label class="form-label">Form Title / Heading</label><input id="set-openHeading" class="form-control" value="${escapeHtml(r.openHeading || 'RECRUITMENT INTAKE')}" /></div>
                <div class="form-group"><label class="form-label">Form Instructions / Notice</label><textarea id="set-openNotice" class="form-control">${escapeHtml(r.openNotice || '')}</textarea></div>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem;">
                  <div class="form-group"><label class="form-label">External Form Link (Optional)</label><input id="set-applyLink" class="form-control" placeholder="https://forms.gle/..." value="${escapeHtml(r.applyLink || '')}" /></div>
                  <div class="form-group"><label class="form-label">Google Sheets Apps Script Web App URL (Instead of MongoDB)</label><input id="set-submitUrl" class="form-control" placeholder="https://script.google.com/macros/s/.../exec" value="${escapeHtml(r.sheetUrl || r.submitUrl || '')}" /></div>
                </div>
                <div id="intake-sheets-hint" style="font-size:0.74rem; color:var(--text-muted); margin:-0.35rem 0 0.85rem;"></div>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.9rem;">
                  <label style="display:flex; align-items:center; gap:0.65rem; padding:0.75rem; background:var(--valo-bg-deep); border:1px solid rgba(22,255,141,0.22); cursor:pointer;">
                    <input type="checkbox" id="set-onePerIp" ${r.oneSubmissionPerIp ? 'checked' : ''} style="width:17px; height:17px; accent-color:var(--valo-green);" />
                    <div>
                      <div style="font-family:var(--font-mono); font-size:0.72rem; font-weight:700; color:#fff; text-transform:uppercase;">1 Submission Per IP</div>
                      <div style="font-size:0.68rem; color:var(--text-muted);">Allow only one submission set per IP address</div>
                    </div>
                  </label>
                  <label style="display:flex; align-items:center; gap:0.65rem; padding:0.75rem; background:var(--valo-bg-deep); border:1px solid rgba(22,255,141,0.22); cursor:pointer;">
                    <input type="checkbox" id="set-blockVpn" ${r.blockVpn ? 'checked' : ''} style="width:17px; height:17px; accent-color:var(--valo-green);" />
                    <div>
                      <div style="font-family:var(--font-mono); font-size:0.72rem; font-weight:700; color:#fff; text-transform:uppercase;">VPN / Proxy Blocker</div>
                      <div style="font-size:0.68rem; color:var(--text-muted);">Block VPN, Tor, and proxy IP submissions</div>
                    </div>
                  </label>
                </div>
                <div style="display:flex; justify-content:space-between; align-items:center; margin:1rem 0 0.75rem;">
                  <span class="form-label" style="margin:0;">Form &amp; Poll Questions Builder</span>
                  <button type="button" class="btn-sm btn-edit" onclick="addBuilderField('intake')">+ Add Question / Poll</button>
                </div>
                <div id="intake-builder-list"></div>
                <div style="margin-top:1.25rem; padding-top:1rem; border-top:1px solid rgba(255,255,255,0.08);">
                  <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.6rem;">
                    <span class="form-label" style="margin:0;">Submitted Responses</span>
                    <button type="button" class="btn-sm btn-edit btn-readonly-copy" onclick="loadRecruitmentSubmissions()">Refresh Responses</button>
                  </div>
                  <div id="recruitment-submissions-list" style="font-size:0.8rem; color:var(--text-muted);">Click "Refresh Responses" to view saved submissions.</div>
                </div>
              </div>

              <button type="submit" class="btn-action" style="margin-top:0.85rem; padding:0.95rem;">Deploy Intake Protocol</button>
            </form>

            <form onsubmit="handleSaveSettingsSection(event, 'contact')" style="padding:1.35rem; background:rgba(15,25,35,0.55); border:1px solid rgba(22,255,141,0.22);">
              <h3 style="font-family:var(--font-mono); font-size:0.82rem; letter-spacing:0.18em; color:var(--valo-green); text-transform:uppercase; margin-bottom:1rem;">02 // Official Communications Relay</h3>
              <div class="form-group"><label class="form-label">Official Email</label><input id="set-email" class="form-control" value="${escapeHtml(c.email || '')}" /></div>
              <div class="form-group"><label class="form-label">HQ Location</label><textarea id="set-location" class="form-control">${escapeHtml(c.location || '')}</textarea></div>
              <div class="form-group"><label class="form-label">LinkedIn URL</label><input id="set-linkedin" class="form-control" value="${escapeHtml(c.linkedin || '')}" /></div>
              <div class="form-group"><label class="form-label">Instagram URL</label><input id="set-instagram" class="form-control" value="${escapeHtml(c.instagram || '')}" /></div>
              <div class="form-group"><label class="form-label">YouTube URL</label><input id="set-youtube" class="form-control" value="${escapeHtml(c.youtube || '')}" /></div>
              <div class="form-group"><label class="form-label">WhatsApp Community URL</label><input id="set-whatsapp" class="form-control" value="${escapeHtml(c.whatsapp || '')}" /></div>
              <button type="submit" class="btn-action" style="margin-top:0.85rem; padding:0.95rem;">Deploy Contact Details</button>
            </form>
          </div>`;
        renderFormBuilderList("intake");
        loadSheetsHint("intake-sheets-hint");
        syncBusyUi();
      } catch (err) {
        showToast("Failed to load settings: " + err.message);
      }
    }

    async function handleSaveSettingsSection(e, section) {
      e.preventDefault();
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); return; }
      const payload = { autoPublish: true };
      let busyLabel = "DEPLOYING SITE SETTINGS...";
      if (section === "recruitment") {
        busyLabel = "DEPLOYING INTAKE PROTOCOL...";
        const isOpen = document.getElementById("set-isOpen").checked;
        payload.recruitment = {
          isOpen,
          badge: document.getElementById("set-badge").value,
          heading: document.getElementById("set-heading").value,
          notice: document.getElementById("set-notice").value,
          openHeading: document.getElementById("set-openHeading").value,
          openNotice: document.getElementById("set-openNotice").value,
          applyLink: document.getElementById("set-applyLink").value,
          sheetUrl: document.getElementById("set-submitUrl").value,
          submitUrl: document.getElementById("set-submitUrl").value,
          oneSubmissionPerIp: Boolean(document.getElementById("set-onePerIp")?.checked),
          blockVpn: Boolean(document.getElementById("set-blockVpn")?.checked),
          formFields: isOpen ? formBuilders.intake : []
        };
      } else if (section === "contact") {
        busyLabel = "DEPLOYING CONTACT DETAILS...";
        payload.contact = {
          email: document.getElementById("set-email").value,
          location: document.getElementById("set-location").value,
          linkedin: document.getElementById("set-linkedin").value,
          instagram: document.getElementById("set-instagram").value,
          youtube: document.getElementById("set-youtube").value,
          whatsapp: document.getElementById("set-whatsapp").value,
        };
      }
      await runWithBusy(busyLabel, async () => {
        try {
          const res = await apiRequest("/api/site_config", "PUT", payload);
          if (res.publishStarted) {
            publishState = { running: true, pendingChanges: true };
            syncPublishButtonUi();
            startPublishPolling();
          }
          showToast(res.message || "Site configuration deployed successfully");
        } catch (err) {
          showToast("Failed to save settings: " + err.message);
        }
      });
    }

    // 7. Access Vault & Super Admin Controls
    async function renderAccountView() {
      try {
        const meRes = await apiRequest("/api/auth/me");
        currentUser = meRes.user;
        updateUserChrome();
        const isSuper = currentUser.role === "super_admin";

        let usersHtml = "";
        if (isSuper) {
          const roster = await apiRequest("/api/superadmin/users");
          usersHtml = `
            <div style="margin-top:2.25rem; border-top:1px solid rgba(255,255,255,0.08); padding-top:1.75rem;">
              <h3 style="font-family:var(--font-mono); font-size:0.82rem; letter-spacing:0.18em; color:var(--valo-green); text-transform:uppercase; margin-bottom:1rem;">03 // MongoDB Registered Accounts (${roster.total})</h3>
              <div style="display:flex; flex-direction:column; gap:0.65rem;">
                ${roster.users.map(u => `
                  <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.5rem; padding:0.85rem 1rem; background:var(--valo-bg-deep); border:1px solid rgba(255,255,255,0.08);">
                    <div>
                      <div style="font-family:var(--font-mono); font-size:0.82rem; font-weight:700;">${escapeHtml(u.email)}</div>
                      <div style="font-family:var(--font-mono); font-size:0.66rem; color:var(--text-muted);">Sponsored by: ${escapeHtml(u.createdBy || 'system')}</div>
                    </div>
                    <span class="badge-tactical ${u.role === 'super_admin' ? 'badge-super' : ''}" style="margin:0;">${u.role === 'super_admin' ? 'SUPER ADMIN' : 'ADMIN'}</span>
                  </div>
                `).join('')}
              </div>
            </div>`;
        }

        document.getElementById("app-content").innerHTML = `
          <div class="settings-panel">
            <div style="margin-bottom:2rem; border-bottom:1px solid rgba(22,255,141,0.2); padding-bottom:1.1rem;">
              <span class="badge-tactical ${isSuper ? 'badge-super' : ''}" style="margin-bottom:0.75rem;">
                <span class="pulse-dot"></span>
                <span>${isSuper ? 'SUPER ADMIN CLEARANCE' : 'ADMIN CLEARANCE'}</span>
              </span>
              <h2 style="font-size:1.55rem; font-weight:700; text-transform:uppercase;">Access Vault &amp; Authorization Hash</h2>
              <p style="color:var(--text-muted); font-size:0.85rem; margin-top:0.35rem;">
                ${isSuper ? 'As Super Admin, your authorization hash can register both new Admins and Super Admins, and you control global Cloudinary rendering.' : 'As Admin, your authorization hash can sponsor new Admin accounts.'}
              </p>
            </div>

            <div style="margin-bottom:1.75rem;">
              <div class="form-label">Signed-In Account Email</div>
              <div style="font-family:var(--font-mono); font-size:0.95rem; color:#fff;">${escapeHtml(currentUser.email)}</div>
            </div>

            <div>
              <div class="form-label">Your Sponsor Authorization Hash</div>
              <div class="hash-vault-box">
                <span class="hash-code" id="my-auth-hash">${escapeHtml(currentUser.authHash)}</span>
                <div style="display:flex; gap:0.5rem;">
                  <button type="button" class="btn-sm btn-edit btn-readonly-copy" onclick="copyToClipboard('${escapeHtml(currentUser.authHash)}')">Copy Hash</button>
                  <button type="button" class="btn-sm btn-delete" onclick="rotateMyHash()">Rotate Hash</button>
                </div>
              </div>
              <p style="font-size:0.78rem; color:var(--text-muted);">Share only with trusted personnel registering a new account. Rotating invalidates the previous hash immediately.</p>
            </div>

            ${isSuper ? `
              <div style="margin-top:1rem; padding:1.25rem; background:var(--valo-bg-deep); border:1px solid rgba(22,255,141,0.3); display:flex; align-items:center; justify-content:space-between; gap:1rem; flex-wrap:wrap;">
                <div>
                  <div class="form-label" style="margin-bottom:0.25rem;">Super Admin // Deployment Environment Target</div>
                  <p style="font-size:0.8rem; color:var(--text-muted);">Active target: <strong>${deploymentTarget === 'test' ? 'TEST (testenvironmentgcmsit.pages.dev)' : 'PROD (greenovationclubmsit.pages.dev)'}</strong></p>
                </div>
                <button type="button" class="cloud-switch-btn ${deploymentTarget === 'test' ? 'off' : ''}" onclick="toggleDeploymentTarget()">
                  <span>${deploymentTarget === 'test' ? 'ENV: TEST' : 'ENV: PROD'}</span>
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </button>
              </div>
              <div style="margin-top:1rem; padding:1.25rem; background:var(--valo-bg-deep); border:1px solid rgba(22,255,141,0.3); display:flex; align-items:center; justify-content:space-between; gap:1rem; flex-wrap:wrap;">
                <div>
                  <div class="form-label" style="margin-bottom:0.25rem;">Super Admin // Reset Test Environment</div>
                  <p style="font-size:0.8rem; color:var(--text-muted);">Copy live production (greenovationclubmsit) to test (testenvironmentgcmsit).</p>
                </div>
                <button type="button" id="btn-sync-prod-test" class="btn-sm btn-edit" style="padding:0.55rem 1rem;" onclick="syncProdToTest()">SYNC PROD &rarr; TEST</button>
              </div>
              <div style="margin-top:1rem; padding:1.25rem; background:var(--valo-bg-deep); border:1px solid rgba(22,255,141,0.3); display:flex; align-items:center; justify-content:space-between; gap:1rem; flex-wrap:wrap;">
                <div>
                  <div class="form-label" style="margin-bottom:0.25rem;">Super Admin // Cloudinary Image Render Toggle</div>
                  <p style="font-size:0.8rem; color:var(--text-muted);">Current mode: <strong>${cloudinaryEnabled ? 'Cloudinary AVIF CDN Enabled' : 'Bypassed — Local Website Images Active'}</strong></p>
                </div>
                <button type="button" class="cloud-switch-btn ${cloudinaryEnabled ? '' : 'off'}" onclick="toggleCloudinaryRender()">
                  <span>${cloudinaryEnabled ? 'CLOUDINARY: ON' : 'CLOUDINARY: OFF'}</span>
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </button>
              </div>
            ` : ''}

            ${usersHtml}
          </div>`;
        syncBusyUi();
      } catch (err) {
        showToast("Failed to load account vault: " + err.message);
      }
    }

    async function rotateMyHash() {
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); return; }
      if (!confirm("Generate a new authorization hash? Your previous hash will stop working.")) return;
      await runWithBusy("ROTATING AUTHORIZATION HASH...", async () => {
        try {
          const res = await apiRequest("/api/auth/rotate-hash", "POST");
          currentUser.authHash = res.authHash;
          showToast("Authorization hash rotated");
          renderAccountView();
        } catch (err) {
          showToast("Rotate failed: " + err.message);
        }
      });
    }

    function startSyncProdTestPolling() {
      if (syncProdTestPoller) return;
      syncProdTestPoller = setInterval(async () => {
        try {
          const st = await apiRequest("/api/superadmin/sync-prod-to-test", "GET");
          if (!st.running) {
            clearInterval(syncProdTestPoller);
            syncProdTestPoller = null;
            busyState.syncProdToTest = false;
            collectionData = {};
            await fetchStats();
            await refreshActiveViewFromServer();
            syncBusyUi();
            showToast(st.lastStatus === "success" ? st.lastMessage : ("Sync failed: " + st.lastMessage));
          }
        } catch {
          clearInterval(syncProdTestPoller);
          syncProdTestPoller = null;
          busyState.syncProdToTest = false;
          syncBusyUi();
        }
      }, 2500);
    }

    async function syncProdToTest() {
      if (!currentUser || currentUser.role !== "super_admin") return;
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); return; }
      if (!confirm("Reset testenvironmentgcmsit to match live production (greenovationclubmsit)?")) return;
      busyState.syncProdToTest = true;
      syncBusyUi();
      try {
        await apiRequest("/api/superadmin/sync-prod-to-test", "POST");
        showToast("Prod -> Test sync started...");
        startSyncProdTestPolling();
      } catch (err) {
        busyState.syncProdToTest = false;
        syncBusyUi();
        showToast("Sync error: " + err.message);
      }
    }

    function copyToClipboard(text) {
      navigator.clipboard.writeText(text);
      showToast(`Copied to clipboard`);
    }

    function openCreateModal(collection) {
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); return; }
      editingId = null;
      document.getElementById("modal-title").textContent = `// Create ${collection.slice(0, -1)}`;
      renderFormFields(collection, {});
      syncBusyUi();
      document.getElementById("modal-container").classList.add("open");
    }

    function openEditModal(collection, id) {
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); return; }
      editingId = id;
      document.getElementById("modal-title").textContent = `// Edit ${collection.slice(0, -1)}`;
      const items = collectionData[collection] || [];
      const item = items.find(i => i.id === id) || {};
      renderFormFields(collection, item);
      syncBusyUi();
      document.getElementById("modal-container").classList.add("open");
    }

    function closeModal() { document.getElementById("modal-container").classList.remove("open"); }

    function toLocalInputVal(ts) {
      if (!ts) return '';
      const ms = ts < 10000000000 ? ts * 1000 : ts;
      const d = new Date(ms);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function renderMediaPathField(label, fieldName, inputId, value, autoFolder, acceptAttr, btnLabel, uploadTarget) {
      const isSuper = currentUser?.role === "super_admin";
      if (isSuper) {
        return `
          <div class="form-group">
            <label class="form-label">${label}</label>
            <input name="${fieldName}" id="${inputId}" class="form-control" value="${escapeHtml(value||'')}" placeholder="${escapeHtml(autoFolder)}..." />
            <div class="img-upload-row">
              <input type="file" id="${inputId}-file" accept="${acceptAttr}" style="display:none;" onchange="handleInlineImageUpload(event, '${inputId}', '${uploadTarget}')" />
              <button type="button" class="btn-sm btn-edit" onclick="document.getElementById('${inputId}-file').click()">${btnLabel}</button>
            </div>
          </div>`;
      }
      const displayPath = value ? escapeHtml(value) : `Auto-assigned on upload (${escapeHtml(autoFolder)}...)`;
      return `
        <div class="form-group">
          <label class="form-label">${label} <span style="color:var(--text-dim); font-size:0.62rem;">(AUTO PATH: ${escapeHtml(autoFolder)})</span></label>
          <input type="hidden" name="${fieldName}" id="${inputId}" value="${escapeHtml(value||'')}" />
          <div style="display:flex; align-items:center; justify-content:space-between; gap:0.75rem; background:var(--valo-bg-deep); border:1px solid rgba(22,255,141,0.22); padding:0.65rem 0.9rem;">
            <span id="${inputId}-preview-text" style="font-family:var(--font-mono); font-size:0.74rem; color:${value ? 'var(--valo-green)' : 'var(--text-muted)'}; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${displayPath}</span>
            <input type="file" id="${inputId}-file" accept="${acceptAttr}" style="display:none;" onchange="handleInlineImageUpload(event, '${inputId}', '${uploadTarget}')" />
            <button type="button" class="btn-sm btn-edit" style="flex-shrink:0;" onclick="document.getElementById('${inputId}-file').click()">${btnLabel}</button>
          </div>
        </div>`;
    }

    function renderFormFields(collection, data) {
      const f = document.getElementById("modal-fields");
      if (collection === "events") {
        const defaultStart = data.startTime ? toLocalInputVal(data.startTime) : toLocalInputVal(Math.floor(Date.now() / 1000) + 86400);
        const defaultEnd = data.endTime ? toLocalInputVal(data.endTime) : toLocalInputVal(Math.floor(Date.now() / 1000) + 90000);
        const evHasForm = Boolean(data.hasForm);
        const evCfg = data.formConfig || {};
        formBuilders.event = Array.isArray(evCfg.formFields) && evCfg.formFields.length
          ? evCfg.formFields.map(fc => ({ ...fc, options: [...(fc.options || [])] }))
          : (evHasForm ? DEFAULT_EVENT_FIELDS.map(fc => ({ ...fc, options: [...(fc.options || [])] })) : []);

        f.innerHTML = `
          <div class="form-group"><label class="form-label">Event Title *</label><input name="title" class="form-control" value="${escapeHtml(data.title||'')}" required /></div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem;">
            <div class="form-group"><label class="form-label">Start Date &amp; Time *</label><input type="datetime-local" name="startDatetime" class="form-control" value="${escapeHtml(defaultStart)}" required /></div>
            <div class="form-group"><label class="form-label">End Date &amp; Time *</label><input type="datetime-local" name="endDatetime" class="form-control" value="${escapeHtml(defaultEnd)}" required /></div>
          </div>
          <div class="form-group"><label class="form-label">Location *</label><input name="location" class="form-control" value="${escapeHtml(data.location||'')}" required /></div>
          ${renderMediaPathField('Banner Image', 'image', 'field-image', data.image || '', '/images/events/', 'image/*', 'Upload Banner', 'events')}
          <div class="form-group"><label class="form-label">Short Summary *</label><textarea name="description" class="form-control" required>${escapeHtml(data.description||'')}</textarea></div>
          <div class="form-group"><label class="form-label">Full Dossier Description</label><textarea name="longDescription" class="form-control" style="min-height:110px;">${escapeHtml(data.longDescription||'')}</textarea></div>

          <div style="margin-top:1.15rem; padding:1rem; background:var(--valo-bg-deep); border:1px solid rgba(22,255,141,0.28);">
            <label style="display:flex; align-items:center; gap:0.75rem; cursor:pointer;">
              <input type="checkbox" id="event-has-form" ${evHasForm ? 'checked' : ''} onchange="toggleEventFormBuilder(this.checked)" style="width:18px; height:18px; accent-color:var(--valo-green);" />
              <div>
                <div style="font-weight:700; font-size:0.88rem; text-transform:uppercase; color:#fff;">Make Registration / Poll Form</div>
                <div style="font-size:0.74rem; color:var(--text-muted);">Participants can open this form by clicking "Initialize Registration" on the event card.</div>
              </div>
            </label>

            <div id="event-form-builder-fields" style="display:${evHasForm ? 'block' : 'none'}; margin-top:1rem; padding-top:1rem; border-top:1px solid rgba(255,255,255,0.08);">
              <div class="form-group"><label class="form-label">Form Heading</label><input id="event-form-heading" class="form-control" value="${escapeHtml(evCfg.heading || '')}" placeholder="e.g. Event Registration &amp; Poll" /></div>
              <div class="form-group"><label class="form-label">Form Notice / Instructions</label><textarea id="event-form-notice" class="form-control" style="min-height:60px;">${escapeHtml(evCfg.notice || '')}</textarea></div>
              <div class="form-group"><label class="form-label">Google Sheets Apps Script Web App URL (Instead of MongoDB)</label><input id="event-form-sheet-url" class="form-control" placeholder="https://script.google.com/macros/s/.../exec" value="${escapeHtml(evCfg.sheetUrl || '')}" /></div>
              <div id="event-sheets-hint" style="font-size:0.72rem; color:var(--text-muted); margin:-0.45rem 0 0.85rem;"></div>
              <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.85rem;">
                <label style="display:flex; align-items:center; gap:0.65rem; padding:0.7rem; background:rgba(15,25,35,0.7); border:1px solid rgba(22,255,141,0.22); cursor:pointer;">
                  <input type="checkbox" id="event-form-one-per-ip" ${evCfg.oneSubmissionPerIp ? 'checked' : ''} style="width:17px; height:17px; accent-color:var(--valo-green);" />
                  <div>
                    <div style="font-family:var(--font-mono); font-size:0.7rem; font-weight:700; color:#fff; text-transform:uppercase;">1 Submission Per IP</div>
                    <div style="font-size:0.66rem; color:var(--text-muted);">Restrict each IP to 1 submission</div>
                  </div>
                </label>
                <label style="display:flex; align-items:center; gap:0.65rem; padding:0.7rem; background:rgba(15,25,35,0.7); border:1px solid rgba(22,255,141,0.22); cursor:pointer;">
                  <input type="checkbox" id="event-form-block-vpn" ${evCfg.blockVpn ? 'checked' : ''} style="width:17px; height:17px; accent-color:var(--valo-green);" />
                  <div>
                    <div style="font-family:var(--font-mono); font-size:0.7rem; font-weight:700; color:#fff; text-transform:uppercase;">VPN / Proxy Blocker</div>
                    <div style="font-size:0.66rem; color:var(--text-muted);">Block VPN, Tor, and proxy IPs</div>
                  </div>
                </label>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center; margin:0.75rem 0;">
                <span class="form-label" style="margin:0;">Event Form &amp; Poll Questions</span>
                <button type="button" class="btn-sm btn-edit" onclick="addBuilderField('event')">+ Add Question / Poll</button>
              </div>
              <div id="event-builder-list"></div>
              ${data.id ? `
                <div style="margin-top:0.85rem; padding-top:0.75rem; border-top:1px solid rgba(255,255,255,0.08);">
                  <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                    <span class="form-label" style="margin:0;">MongoDB Event Responses</span>
                    <button type="button" class="btn-sm btn-edit btn-readonly-copy" onclick="loadEventSubmissions('${escapeHtml(data.id)}')">Refresh Responses</button>
                  </div>
                  <div id="event-submissions-list" style="font-size:0.76rem; color:var(--text-muted);">Click "Refresh Responses" to view saved submissions.</div>
                </div>
              ` : ''}
            </div>
          </div>`;
        setTimeout(() => {
          renderFormBuilderList("event");
          if (evHasForm) loadSheetsHint("event-sheets-hint");
        }, 0);
      } else if (collection === "members") {
        const tenureObj = (data.tenure && typeof data.tenure === "object") ? data.tenure : {};
        const startVal = tenureObj.startDate || "2026-06-01";
        const endVal = tenureObj.endDate || "2027-06-30";
        f.innerHTML = `
          <div class="form-group"><label class="form-label">Full Name *</label><input name="name" class="form-control" value="${escapeHtml(data.name||'')}" required /></div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem;">
            <div class="form-group"><label class="form-label">Role *</label><input name="role" class="form-control" value="${escapeHtml(data.role||'')}" required /></div>
            <div class="form-group"><label class="form-label">Category</label><select name="category" class="form-control" onchange="const row=document.getElementById('member-tenure-row'); if(row) row.style.display=this.value==='faculty'?'none':'grid';"><option value="core" ${data.category==='core'?'selected':''}>Core</option><option value="executive" ${data.category==='executive'?'selected':''}>Executive</option><option value="advisor" ${data.category==='advisor'?'selected':''}>Advisor</option><option value="faculty" ${data.category==='faculty'?'selected':''}>Faculty</option><option value="past" ${data.category==='past'?'selected':''}>Past</option></select></div>
          </div>
          <div id="member-tenure-row" style="display:${data.category==='faculty'?'none':'grid'}; grid-template-columns:1fr 1fr; gap:0.75rem;">
            <div class="form-group"><label class="form-label">Tenure Start Date</label><input type="date" name="tenureStart" class="form-control" value="${escapeHtml(startVal)}" /></div>
            <div class="form-group"><label class="form-label">Tenure End Date</label><input type="date" name="tenureEnd" class="form-control" value="${escapeHtml(endVal)}" /></div>
          </div>
          <div class="form-group"><label class="form-label">Legacy</label><select name="legacy" class="form-control"><option value="" ${!data.legacy?'selected':''}>None</option><option value="founder" ${data.legacy==='founder'?'selected':''}>Founder</option></select></div>
          ${renderMediaPathField('Profile Picture', 'image', 'field-image', data.image || '', '/images/members/', 'image/*', 'Upload Picture', 'members')}
          <div class="form-group"><label class="form-label">LinkedIn URL</label><input name="linkedin" class="form-control" value="${escapeHtml(data.socials?.linkedin||'')}" /></div>
          <div class="form-group"><label class="form-label">GitHub URL</label><input name="github" class="form-control" value="${escapeHtml(data.socials?.github||'')}" /></div>`;
      } else if (collection === "achievements") {
        f.innerHTML = `
          <div class="form-group"><label class="form-label">Milestone Title *</label><input name="title" class="form-control" value="${escapeHtml(data.title||'')}" required /></div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem;">
            <div class="form-group"><label class="form-label">Year *</label><input name="year" class="form-control" value="${escapeHtml(data.year||'2026')}" required /></div>
            <div class="form-group"><label class="form-label">Icon</label><select name="icon" class="form-control"><option value="Award" ${data.icon==='Award'?'selected':''}>Award</option><option value="Trophy" ${data.icon==='Trophy'?'selected':''}>Trophy</option><option value="Globe" ${data.icon==='Globe'?'selected':''}>Globe</option><option value="Star" ${data.icon==='Star'?'selected':''}>Star</option><option value="Shield" ${data.icon==='Shield'?'selected':''}>Shield</option></select></div>
          </div>
          ${renderMediaPathField('Proof Image', 'image', 'field-image', data.image || '', '/images/achievements/', 'image/*', 'Upload Proof', 'achievements')}
          <div class="form-group"><label class="form-label">Summary *</label><textarea name="description" class="form-control" required>${escapeHtml(data.description||'')}</textarea></div>
          <div class="form-group"><label class="form-label">Detailed Record</label><textarea name="longDescription" class="form-control">${escapeHtml(data.longDescription||'')}</textarea></div>`;
      } else if (collection === "magazines") {
        f.innerHTML = `
          <div class="form-group"><label class="form-label">Publication Title *</label><input name="title" class="form-control" value="${escapeHtml(data.title||'')}" required /></div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem;">
            <div class="form-group"><label class="form-label">Edition *</label><input name="edition" class="form-control" value="${escapeHtml(data.edition||'')}" required /></div>
            <div class="form-group"><label class="form-label">Academic Year *</label><input name="year" class="form-control" value="${escapeHtml(data.year||'2025-2026')}" required /></div>
          </div>
          ${renderMediaPathField('Cover Image', 'coverImage', 'field-image', data.coverImage || '', '/images/publications/', 'image/*', 'Upload Cover', 'magazines')}
          ${renderMediaPathField('PDF Document', 'pdfUrl', 'field-pdf', data.pdfUrl || '', '/pdfs/', 'application/pdf', 'Upload PDF', 'pdfs')}
          <div class="form-group"><label class="form-label">Description</label><textarea name="description" class="form-control">${escapeHtml(data.description||'')}</textarea></div>`;
      }
    }

    function handleInlineImageUpload(e, targetInputId, uploadTarget = 'uploads') {
      const file = e.target.files[0];
      if (!file) return;
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); e.target.value = ""; return; }
      const reader = new FileReader();
      reader.onload = async () => {
        await runWithBusy("UPLOADING ASSET...", async () => {
          try {
            const res = await apiRequest("/api/upload", "POST", { filename: file.name, data: reader.result, target: uploadTarget });
            document.getElementById(targetInputId).value = res.url;
            const previewText = document.getElementById(`${targetInputId}-preview-text`);
            if (previewText) {
              previewText.textContent = res.url;
              previewText.style.color = "var(--valo-green)";
            }
            showToast(`Uploaded to ${res.url}`);
          } catch (err) { showToast("Upload failed: " + err.message); }
          finally { e.target.value = ""; }
        });
      };
      reader.readAsDataURL(file);
    }

    async function handleFormSubmit(e) {
      e.preventDefault();
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); return; }
      const fd = new FormData(e.target);
      const payload = {};
      for (const [k, v] of fd.entries()) payload[k] = v;
      if (currentTab === "events") {
        if (payload.startDatetime) {
          payload.startTime = Math.floor(new Date(payload.startDatetime).getTime() / 1000);
          delete payload.startDatetime;
        }
        if (payload.endDatetime) {
          payload.endTime = Math.floor(new Date(payload.endDatetime).getTime() / 1000);
          delete payload.endDatetime;
        }
        payload.hasForm = Boolean(document.getElementById("event-has-form")?.checked);
        payload.formConfig = payload.hasForm ? {
          heading: document.getElementById("event-form-heading")?.value || "",
          notice: document.getElementById("event-form-notice")?.value || "",
          sheetUrl: document.getElementById("event-form-sheet-url")?.value || "",
          oneSubmissionPerIp: Boolean(document.getElementById("event-form-one-per-ip")?.checked),
          blockVpn: Boolean(document.getElementById("event-form-block-vpn")?.checked),
          formFields: formBuilders.event || []
        } : { heading: "", notice: "", sheetUrl: "", oneSubmissionPerIp: false, blockVpn: false, formFields: [] };
      }
      if (currentTab === "members") {
        payload.socials = { linkedin: payload.linkedin || "", github: payload.github || "" };
        if (payload.category !== "faculty") {
          payload.tenure = {
            startDate: payload.tenureStart || "2026-06-01",
            endDate: payload.tenureEnd || "2027-06-30"
          };
        } else {
          delete payload.tenure;
        }
        delete payload.tenureStart;
        delete payload.tenureEnd;
        delete payload.linkedin;
        delete payload.github;
      }
      await runWithBusy(editingId ? "UPDATING ENTRY..." : "CREATING ENTRY...", async () => {
        try {
          if (editingId) {
            await apiRequest(`/api/${currentTab}/${editingId}`, "PUT", payload);
            showToast("Entry updated successfully");
          } else {
            await apiRequest(`/api/${currentTab}`, "POST", payload);
            showToast("New entry created");
          }
          closeModal();
          await Promise.all([loadCollection(currentTab), fetchStats()]);
        } catch (err) { showToast("Error saving: " + err.message); }
      });
    }

    async function deleteItem(collection, id) {
      if (isConsoleBusy()) { showToast("Operation in progress. Please wait..."); return; }
      if (!confirm(`Permanently delete this item?`)) return;
      await runWithBusy("DELETING ENTRY...", async () => {
        try {
          await apiRequest(`/api/${collection}/${id}`, "DELETE");
          showToast("Item deleted");
          await Promise.all([loadCollection(collection), fetchStats()]);
        } catch (err) { showToast("Delete failed: " + err.message); }
      });
    }

    async function initApp() {
      updateUserChrome();
      await fetchStats();
      switchTab("overview");
    }

    function configurePortalChrome() {
      const isSuperPortal = PORTAL_ROLE === "super_admin";
      const badge = document.getElementById("portal-gatekeeper-badge");
      const title = document.getElementById("portal-lock-title");
      const sub = document.getElementById("portal-lock-sub");
      const switchLink = document.getElementById("portal-switch-link");
      const loginRole = document.getElementById("login-role");
      const regRole = document.getElementById("reg-role");
      const emailInput = document.getElementById("login-email");

      if (badge) badge.textContent = isSuperPortal ? "SUPER ADMIN PORTAL // /superadmin/" : "ADMIN PORTAL // /admin/";
      if (title) title.innerHTML = isSuperPortal ? "Green<span>ovation</span> Super Admin" : "Green<span>ovation</span> Admin";
      if (sub) sub.textContent = isSuperPortal ? "Super Admin clearance required for environment, deployment, and vault controls." : "Admin clearance portal for content & media operations.";
      if (switchLink) {
        switchLink.href = isSuperPortal ? "/admin/" : "/superadmin/";
        switchLink.innerHTML = isSuperPortal ? "&larr; Switch to Admin Portal (/admin/)" : "Switch to Super Admin Portal (/superadmin/) &rarr;";
      }
      if (loginRole) {
        loginRole.value = PORTAL_ROLE;
        loginRole.onchange = () => {
          const targetUrl = loginRole.value === "super_admin" ? "/superadmin/" : "/admin/";
          if (window.location.pathname !== targetUrl) {
            window.location.href = targetUrl;
          }
        };
      }
      if (regRole) {
        regRole.value = PORTAL_ROLE;
        regRole.onchange = () => {
          const targetUrl = regRole.value === "super_admin" ? "/superadmin/" : "/admin/";
          if (window.location.pathname !== targetUrl) {
            window.location.href = targetUrl;
          }
        };
      }
      if (emailInput) {
        emailInput.placeholder = isSuperPortal ? "superadmin@greenovation.msit" : "admin@greenovation.msit";
      }
    }

    window.addEventListener("DOMContentLoaded", async () => {
      configurePortalChrome();
      try {
        const res = await fetch(`${AUTH_API_PREFIX}/verify`, {
          headers: { "Authorization": `Bearer ${sessionStorage.getItem("greenovation_cms_token") || ""}` },
          credentials: "include"
        });
        const data = await res.json();
        if (data.authenticated && data.user) {
          if (data.user.role !== PORTAL_ROLE) {
            window.location.replace(data.user.role === "super_admin" ? "/superadmin/" : "/admin/");
            return;
          }
          currentUser = data.user;
          document.getElementById("gatekeeper").style.display = "none";
          initApp();
        }
      } catch {
        console.log("Waiting for clearance login...");
      }
    });
  
