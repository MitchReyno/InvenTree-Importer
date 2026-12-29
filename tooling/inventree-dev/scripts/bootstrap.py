"""Make the local development InvenTree ready: admin, intake users and API tokens.

Runs inside the one-shot init container through `manage.py shell`. Secrets
arrive through that container's private env file; the resulting tokens are
written to the container's own /tmp for the CLI to copy, never to a volume.
A ready stamp on the data volume then records the image, this script, the applied
migration count and the sign-in return addresses, so a later start can skip init.
The stamp holds no secrets.
"""

import datetime
import hashlib
import json
import os

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.db import connection
from oauth2_provider.models import get_application_model

from users.models import ApiToken, RuleSet, UserProfile
from users.ruleset import RULESET_NAMES

TOKEN_NAME = "bench-intake-dev"
OUTPUT = "/tmp/bench-intake-tokens.json"
READY_STAMP = "/home/inventree/data/.bench-intake-ready"
User = get_user_model()
SIGN_IN_CLIENT = "bench-intake-dev"


def group(name, *, write):
    """A group with view on every ruleset, and add/change/delete when writing."""
    found, _ = Group.objects.get_or_create(name=name)
    for ruleset in RULESET_NAMES:
        rule, _ = RuleSet.objects.get_or_create(name=ruleset, group=found)
        rule.can_view = True
        rule.can_add = rule.can_change = rule.can_delete = write and ruleset != "admin"
        rule.save()
    found.save()
    return found


def user(name, *, member_of, staff, superuser=False, password=None):
    found, _ = User.objects.get_or_create(username=name)
    found.is_active = True
    found.is_staff = staff
    found.is_superuser = superuser
    found.email = f"{name}@localhost"
    if password:
        found.set_password(password)
    else:
        found.set_unusable_password()
    found.save()
    # The shell counts as a read-only command, so InvenTree's signal skips the profile.
    UserProfile.objects.get_or_create(user=found)
    if member_of is not None:
        found.groups.set([member_of])
    return found


def token(owner, stored):
    """Reuse a stored token that still matches and has not expired; else issue a new one."""
    today = datetime.date.today()
    existing = ApiToken.objects.filter(user=owner, name=TOKEN_NAME)
    found = ApiToken.get_from_string(stored) if stored else None
    if found and existing.filter(pk=found.pk, revoked=False, expiry__gt=today).exists():
        return stored
    existing.delete()
    # InvenTree keeps only a digest, so the whole token can be read just once, from this object.
    return ApiToken.objects.create(user=owner, name=TOKEN_NAME).token


def sign_in_client(client_id, client_secret, redirect_uris):
    """The confidential client the app signs in with. Saving hashes the secret."""
    Application = get_application_model()
    found = Application.objects.filter(name=SIGN_IN_CLIENT).first() or Application(
        name=SIGN_IN_CLIENT
    )
    found.client_id = client_id
    found.client_secret = client_secret
    found.hash_client_secret = True
    found.client_type = Application.CLIENT_CONFIDENTIAL
    found.authorization_grant_type = Application.GRANT_AUTHORIZATION_CODE
    found.algorithm = Application.RS256_ALGORITHM
    found.redirect_uris = redirect_uris
    found.skip_authorization = False
    found.full_clean()
    found.save()


def write_ready_stamp():
    """Record what this init applied. The CLI compares it on the next start."""
    with open("/opt/bench-intake/bootstrap.py", "rb") as handle:
        script = handle.read()
    with connection.cursor() as cursor:
        cursor.execute("SELECT COUNT(*) FROM django_migrations")
        applied = int(cursor.fetchone()[0])
    payload = {
        "image": os.environ["BENCH_INTAKE_IMAGE"],
        "bootstrap_sha256": hashlib.sha256(script).hexdigest(),
        "migrations": applied,
        "redirect_uris": os.environ["BENCH_INTAKE_REDIRECT_URIS"],
    }
    temporary = f"{READY_STAMP}.tmp"
    stamp = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(stamp, "w") as handle:
        json.dump(payload, handle)
        handle.write("\n")
    os.replace(temporary, READY_STAMP)


admin_password = os.environ["INVENTREE_ADMIN_PASSWORD"]
user("admin", member_of=None, staff=True, superuser=True, password=admin_password)
reader = user(
    "intake-reader", member_of=group("intake-readers", write=False), staff=False
)
# Not staff, so that what InvenTree allows only staff is refused here as on a real server.
writer = user(
    "intake-writer", member_of=group("intake-writers", write=True), staff=False
)

# Accounts for signing in to the app: one with the writer's permissions and one that can only view.
user(
    "intake-owner",
    member_of=group("intake-writers", write=True),
    staff=False,
    password=os.environ["BENCH_INTAKE_OWNER_PASSWORD"],
)
user(
    "intake-limited",
    member_of=group("intake-readers", write=False),
    staff=False,
    password=os.environ["BENCH_INTAKE_LIMITED_PASSWORD"],
)
sign_in_client(
    os.environ["BENCH_INTAKE_CLIENT_ID"],
    os.environ["BENCH_INTAKE_CLIENT_SECRET"],
    os.environ["BENCH_INTAKE_REDIRECT_URIS"],
)

result = {
    "reader": token(reader, os.environ.get("BENCH_INTAKE_READER_TOKEN", "")),
    "writer": token(writer, os.environ.get("BENCH_INTAKE_WRITER_TOKEN", "")),
}
descriptor = os.open(OUTPUT, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(descriptor, "w") as handle:
    json.dump(result, handle)

write_ready_stamp()
print("bench-intake bootstrap complete")
