from django.contrib import admin
from django.urls import path, include
from rest_framework.routers import DefaultRouter
from rest_framework_simplejwt.views import (
    TokenObtainPairView,
    TokenRefreshView,
)
from accounts.views import UserViewSet
from emergencies.views import (
    BuildingViewSet, 
    NodeViewSet, 
    IncidentViewSet, 
    SystemSettingViewSet
)

router = DefaultRouter()
router.register(r'users', UserViewSet)
router.register(r'buildings', BuildingViewSet)
router.register(r'nodes', NodeViewSet)
router.register(r'incidents', IncidentViewSet)
router.register(r'settings', SystemSettingViewSet, basename='settings')

urlpatterns = [
    path('admin/', admin.site.urls),
    path('api/', include(router.urls)),
    path('api/accounts/', include('accounts.urls')), # Routes /api/accounts/register/
    path('api/accounts/login/', TokenObtainPairView.as_view(), name='token_obtain_pair'),
    path('api/accounts/token/refresh/', TokenRefreshView.as_view(), name='token_refresh'),
    path('api/', include('emergencies.urls')),
]