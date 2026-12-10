from .auth import auth_bp
from .collections import collections_bp
from .form_auth import form_auth_bp
from .media import media_bp
from .pages import pages_bp
from .publish import publish_bp
from .superadmin import superadmin_bp


def register_blueprints(app) -> None:
    app.register_blueprint(auth_bp)
    app.register_blueprint(superadmin_bp)
    app.register_blueprint(publish_bp)
    app.register_blueprint(media_bp)
    app.register_blueprint(form_auth_bp)
    app.register_blueprint(collections_bp)
    app.register_blueprint(pages_bp)

