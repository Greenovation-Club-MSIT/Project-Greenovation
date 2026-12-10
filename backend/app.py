from cms import create_app
from cms.config import DEPLOYMENT_TARGETS, HOST, IS_PROD, MONGODB_DB_NAME, PORT
from cms.db import db

app = create_app()

if __name__ == "__main__":
    print(
        f"""
=======================================================================
   GREENOVATION HARDENED HEADLESS CMS CONTROL CENTER (FLASK + MONGODB)
-----------------------------------------------------------------------
  * Admin Portal         :  http://localhost:{PORT}/admin/
  * Super Admin Portal   :  http://localhost:{PORT}/superadmin/
  * Health & Status      :  http://localhost:{PORT}/api/health
  * MongoDB Database     :  {MONGODB_DB_NAME}
  * Auth & RBAC          :  Separate Admin & Super Admin Routes
  * Super Admin Controls :  ENV Toggle + Cloudinary + Prod->Test Sync
  * Host Address         :  http://{HOST}:{PORT}
=======================================================================
"""
    )
    app.run(host=HOST, port=PORT, debug=not IS_PROD, use_reloader=not IS_PROD)
