# One account per workload, no key and no project-level role (ADR-0215,
# "Built in PT-10a5"; P6). Each reads only what it needs: the web service the
# bucket's objects through a custom role and its seven secrets, each job its
# one database secret, and all three the database server's CA (ADR-0228).
# Nobody may read the bucket's settings or policy, sign as an account or act
# as one. infra/policy/iam.json holds this set exactly.
resource "google_service_account" "web" {
  account_id   = "vtv-web-run"
  display_name = "Web service"
}

resource "google_service_account" "migrate" {
  account_id   = "vtv-migrate-job"
  display_name = "Migrate job"
}

resource "google_service_account" "ops" {
  account_id   = "vtv-ops-job"
  display_name = "Ops job"
}

# The web service's objects in the one bucket: read, list, write and delete
# (ADR-0196), nothing on the bucket itself.
resource "google_project_iam_custom_role" "web_objects" {
  role_id     = "vtvWebObjects"
  title       = "Web service content objects"
  stage       = "GA"
  permissions = ["storage.objects.create", "storage.objects.delete", "storage.objects.get", "storage.objects.list"]
}

resource "google_storage_bucket_iam_member" "web_objects" {
  bucket = google_storage_bucket.content.name
  role   = format("projects/%s/roles/%s", var.project_id, google_project_iam_custom_role.web_objects.role_id)
  member = google_service_account.web.member
}

resource "google_secret_manager_secret_iam_member" "web" {
  for_each = toset([
    "database-url-web",
    "healthcheck-api-token",
    "mfa-secret-key",
    "session-secret",
    "smtp-password",
    "smtp-user",
    "storage-signing-secret",
  ])

  secret_id = google_secret_manager_secret.this[each.value].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.web.member
}

resource "google_secret_manager_secret_iam_member" "migrate" {
  secret_id = google_secret_manager_secret.this["database-url-migrate"].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.migrate.member
}

resource "google_secret_manager_secret_iam_member" "ops" {
  secret_id = google_secret_manager_secret.this["database-url-ops"].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.ops.member
}

# The database server's CA certificate (ADR-0228, PT-11b4; P6): public, not a
# credential, so each of the three accounts reads it to verify the server it
# connects to. How it reaches a container is PT-11b5's.
resource "google_secret_manager_secret_iam_member" "database_server_ca" {
  for_each = {
    migrate = google_service_account.migrate.member
    ops     = google_service_account.ops.member
    web     = google_service_account.web.member
  }

  secret_id = google_secret_manager_secret.this["database-server-ca"].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = each.value
}

# Enabling Compute Engine makes a default account holding Editor. This takes
# Editor from the project's default accounts, after the APIs are on, so the
# account exists first; destroying the code gives nothing back (S10, C-15).
resource "google_project_default_service_accounts" "this" {
  project        = var.project_id
  action         = "DEPRIVILEGE"
  restore_policy = "NONE"
  depends_on     = [google_project_service.this]
}
