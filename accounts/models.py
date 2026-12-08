from django.contrib.auth.models import AbstractUser
from django.db import models


ROLE_CHOICES = (
    ('main_admin', 'Main Admin'),
    ('safety_admin', 'Safety Office Admin'),
    ('university_admin', 'University Admin'),
    ('drrm_admin', 'DRRM Team Admin'),
    ('responder', 'Security Team'),
    ('student', 'Student'),
)

STATUS_CHOICES = (
    ('active', 'Active'),
    ('inactive', 'Inactive'),
)


class User(AbstractUser):

    role = models.CharField(
        max_length=30,
        choices=ROLE_CHOICES,
        default='student'
    )

    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default='active'
    )

    phone = models.CharField(
        max_length=15,
        blank=True,
        null=True
    )

    # Students only: links the account to their wearable (Node.student_number),
    # so they see the alerts from their own device.
    student_number = models.CharField(max_length=20, blank=True, db_index=True)

    created_at = models.DateTimeField(auto_now_add=True)

    class Meta(AbstractUser.Meta):
        constraints = [
            models.UniqueConstraint(
                fields=["student_number"],
                condition=~models.Q(student_number=""),
                name="unique_student_number",
            )
        ]

    def save(self, *args, **kwargs):
        # Matched against the wearable's student number (Node.student_number)
        self.student_number = (self.student_number or "").strip()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.get_full_name() or self.username} ({self.get_role_display()})"
