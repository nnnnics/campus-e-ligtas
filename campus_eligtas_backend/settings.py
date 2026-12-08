"""
Django settings for campus_eligtas_backend project.
"""

import os
from pathlib import Path

import dj_database_url

BASE_DIR = Path(__file__).resolve().parent.parent

# On Render, set SECRET_KEY as an environment variable.
SECRET_KEY = os.environ.get('SECRET_KEY', 'django-insecure-local-dev-only')

# On Render, set DEBUG to False. Locally it defaults to True.
DEBUG = os.environ.get('DEBUG', 'True') == 'True'

ALLOWED_HOSTS = ['127.0.0.1', 'localhost', '.onrender.com']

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

# Database
# Production: Neon Postgres, from the DATABASE_URL environment variable on Render
# (Neon's *pooled* connection string, with sslmode=require). Never put it in the repo.
# On your computer, without DATABASE_URL: SQLite.
#
# Neon's free tier suspends the database after a few idle minutes, which drops
# open connections. So connections are not kept between requests by default
# (DB_CONN_MAX_AGE=0), and a kept connection is checked before it is reused.
DATABASE_URL = os.environ.get('DATABASE_URL', '')

DATABASES = {
    'default': dj_database_url.config(
        default=f"sqlite:///{BASE_DIR / 'db.sqlite3'}",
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

# CORS Configuration
CORS_ALLOW_ALL_ORIGINS = False
CORS_ALLOWED_ORIGINS = [
    "http://127.0.0.1:5500",
    "http://localhost:5500",
    "https://campus-eligtas.onrender.com",
]
CSRF_TRUSTED_ORIGINS = [
    "https://campus-eligtas-api.onrender.com",
    "https://campus-eligtas.onrender.com",
]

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
CHANNEL_LAYERS = {
    "default": {
        "BACKEND": "channels.layers.InMemoryChannelLayer",
    },
}
