"""
Django settings for campus_eligtas_backend project.
"""

import os
import sys
from pathlib import Path

import dj_database_url
from django.core.exceptions import ImproperlyConfigured

BASE_DIR = Path(__file__).resolve().parent.parent


def load_env_file(path):
    """Read KEY=VALUE lines from a local .env file (never committed; see .env.example).
    A variable already set in the environment (as on Render) is never replaced."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        os.environ.setdefault(key.strip(), value)


load_env_file(Path(os.environ.get("ENV_FILE", BASE_DIR / ".env")))


def env_list(name, default=''):
    """A comma-separated environment variable as a list."""
    return [item.strip() for item in os.environ.get(name, default).split(',') if item.strip()]


# Render sets RENDER=true on its servers (and during the build).
ON_RENDER = os.environ.get('RENDER', '').lower() == 'true'

# Every production setting comes from environment variables (render.yaml
# lists them). Without them, the defaults below are for your own computer.
# Render generates SECRET_KEY as 256 random bits written in 44 characters;
# "check --deploy" warns below 50 characters (W009), which is safe to ignore
# for that value.
SECRET_KEY = os.environ.get('SECRET_KEY', '')
if not SECRET_KEY:
    if ON_RENDER:
        raise ImproperlyConfigured('Set the SECRET_KEY environment variable.')
    SECRET_KEY = 'django-insecure-local-dev-only'

# True on your computer, False on Render unless DEBUG=True is set there.
DEBUG = os.environ.get('DEBUG', 'False' if ON_RENDER else 'True') == 'True'

ALLOWED_HOSTS = env_list('ALLOWED_HOSTS', '127.0.0.1,localhost')

# Render's own address for this service (such as campus-eligtas-api.onrender.com)
RENDER_EXTERNAL_HOSTNAME = os.environ.get('RENDER_EXTERNAL_HOSTNAME', '')
if RENDER_EXTERNAL_HOSTNAME and RENDER_EXTERNAL_HOSTNAME not in ALLOWED_HOSTS:
    ALLOWED_HOSTS.append(RENDER_EXTERNAL_HOSTNAME)

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",

    # Third-party apps
    "rest_framework",
    "corsheaders",
    "channels",

    # Campus E-LIGTAS apps
    "accounts",
    "emergencies",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = 'campus_eligtas_backend.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'campus_eligtas_backend.wsgi.application'

# Django Channels
ASGI_APPLICATION = 'campus_eligtas_backend.asgi.application'

# Database: Neon Postgres, everywhere.
# On Render: the DATABASE_URL environment variable (Neon's *pooled* string).
# On your computer: DATABASE_URL in the .env file next to manage.py.
# Never put it in the repo. "manage.py test" alone uses a throwaway in-memory
# database, so tests never touch the real data.
#
# Neon's free tier suspends the database after a few idle minutes, which drops
# open connections. So connections are not kept between requests by default
# (DB_CONN_MAX_AGE=0), and a kept connection is checked before it is reused.
RUNNING_TESTS = len(sys.argv) > 1 and sys.argv[1] == 'test'
DATABASE_URL = 'sqlite://:memory:' if RUNNING_TESTS else os.environ.get('DATABASE_URL', '')

if not DATABASE_URL:
    raise ImproperlyConfigured(
        'No database configured. Put DATABASE_URL=<your Neon connection string> '
        'in the .env file next to manage.py (see .env.example), or set it in the '
        'environment (on Render: the API service > Environment).'
    )

DATABASES = {
    'default': dj_database_url.parse(
        DATABASE_URL,
        conn_max_age=int(os.environ.get('DB_CONN_MAX_AGE', '0')),
        conn_health_checks=True,
        ssl_require=DATABASE_URL.startswith(('postgres://', 'postgresql://')),
    )
}

# Neon's pooled connection (host name contains "-pooler") runs PgBouncer in
# transaction mode, which does not support Postgres server-side cursors.
if '-pooler.' in DATABASE_URL:
    DATABASES['default']['DISABLE_SERVER_SIDE_CURSORS'] = True

# Password validation
AUTH_PASSWORD_VALIDATORS = [
    {
        'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator',
    },
]

# Internationalization
LANGUAGE_CODE = 'en-us'
TIME_ZONE = 'Asia/Manila'
USE_I18N = True
USE_TZ = True

# Static files
STATIC_URL = 'static/'
STATIC_ROOT = BASE_DIR / 'staticfiles'

# HTTPS behind Render's proxy
SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')

# HTTPS only. On by default on Render; off on your computer, where the API is
# plain http://127.0.0.1:8000. Set HTTPS_ONLY=True/False to override.
HTTPS_ONLY = os.environ.get('HTTPS_ONLY', 'True' if ON_RENDER else 'False') == 'True'

if HTTPS_ONLY:
    # Send http:// requests to https:// (Render's health check is exempt)
    SECURE_SSL_REDIRECT = True
    SECURE_REDIRECT_EXEMPT = [r'^health/$']

    # Browsers remember to use only HTTPS for this host (seconds; 1 year).
    # "Subdomains" means subdomains of the API's own host name, not of
    # onrender.com. Preloading needs a domain you own, so it stays off
    # (check --deploy warning W021 silenced below).
    SECURE_HSTS_SECONDS = int(os.environ.get('SECURE_HSTS_SECONDS', '31536000'))
    SECURE_HSTS_INCLUDE_SUBDOMAINS = True
    SECURE_HSTS_PRELOAD = False
    SILENCED_SYSTEM_CHECKS = ['security.W021']

    # Session and CSRF cookies (Django admin) only travel over HTTPS
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True

# Cookies are not readable by page scripts; the dashboards use JWT tokens,
# not cookies, so this changes nothing for them.
SESSION_COOKIE_HTTPONLY = True
CSRF_COOKIE_HTTPONLY = True
X_FRAME_OPTIONS = 'DENY'
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = 'strict-origin-when-cross-origin'

# Web pages allowed to call this API: the static site on Render, or Live
# Server on your computer. Comma-separated, with https:// and no trailing slash.
CORS_ALLOW_ALL_ORIGINS = False
CORS_ALLOWED_ORIGINS = env_list(
    'CORS_ALLOWED_ORIGINS', 'http://127.0.0.1:5500,http://localhost:5500'
)
CSRF_TRUSTED_ORIGINS = env_list('CSRF_TRUSTED_ORIGINS')
if RENDER_EXTERNAL_HOSTNAME:
    own_origin = f'https://{RENDER_EXTERNAL_HOSTNAME}'
    if own_origin not in CSRF_TRUSTED_ORIGINS:
        CSRF_TRUSTED_ORIGINS.append(own_origin)

# Django REST Framework
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "rest_framework_simplejwt.authentication.JWTAuthentication",
    )
}

AUTH_USER_MODEL = "accounts.User"

# Campus building outlines. The web map draws this same file, and the backend
# uses it to find which building an SOS came from (emergencies/geo.py).
CAMPUS_BUILDINGS_GEOJSON = BASE_DIR / "Campus Eligtas" / "data" / "campus_buildings.geojson"

# Device status reports (every 5 s) are kept in memory and saved only when the
# device moved this many meters, plus a heartbeat save every so many seconds.
# Keep the heartbeat above 300 s so the Neon database can suspend between saves.
DEVICE_MOVE_WRITE_M = float(os.environ.get('DEVICE_MOVE_WRITE_M', '10'))
DEVICE_HEARTBEAT_SECONDS = int(os.environ.get('DEVICE_HEARTBEAT_SECONDS', '600'))


# Django Channels - Notification Layer
# In memory: live updates reach only websockets connected to this same server
# process. Fine for Render's free plan (one instance). With more instances,
# switch to channels_redis.
CHANNEL_LAYERS = {
    "default": {
        "BACKEND": "channels.layers.InMemoryChannelLayer",
    },
}


# Web Push (alerts on phones and closed browsers). Free: the browsers' own push
# services deliver them. Without these two values the server makes a key pair
# itself and keeps it in the database (emergencies.WebPushKey).
VAPID_PUBLIC_KEY = os.environ.get('VAPID_PUBLIC_KEY', '')
VAPID_PRIVATE_KEY = os.environ.get('VAPID_PRIVATE_KEY', '')
# Contact the push services may use (an https address or mailto:)
VAPID_SUBJECT = os.environ.get('VAPID_SUBJECT', 'https://campus-eligtas-web.onrender.com')
