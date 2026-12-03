# What is kept of the logs, and where (ADR-0217; P16). The retention and the
# lock are the owner's answers to PT-10 Q4 and Q5(b) (V29, V29b and V30,
# infra/approved-values.json). Every filter is the CTO's reading of what the
# entries hold, inferred; G1 proves each one. infra/policy/logging.json holds
# the names and the filters.

# The 7-year record (C-24): the migrate job's runs and the audit entries that
# start, change or delete it, every read of a secret's value and every
# statement pgaudit records. Unlocked, as locking is irreversible, and never
# destroyed by an apply. The ops job's entries are kept in a bucket of their
# own, the one the runners' view sits on (ADR-0220 Decision 8).
resource "google_logging_project_bucket_config" "records" {
  project         = var.project_id
  location        = var.region
  bucket_id       = "vtv-records"
  retention_days  = 2557
  locked          = false
  deletion_policy = "PREVENT"
}

resource "google_logging_project_sink" "records" {
  name = "vtv-records"
  destination = join("/", [
    "logging.googleapis.com/projects", var.project_id, "locations", var.region,
    "buckets", google_logging_project_bucket_config.records.bucket_id,
  ])
  filter = join(" ", [
    "(resource.type = \"cloud_run_job\" AND resource.labels.job_name = \"vtv-migrate-job\")",
    "OR (log_id(\"cloudaudit.googleapis.com/data_access\") AND",
    "protoPayload.serviceName = (\"secretmanager.googleapis.com\" OR \"cloudsql.googleapis.com\"))",
  ])

  exclusions {
    name   = "vtv-token-urls"
    filter = "httpRequest.requestUrl : \"token=\""
  }
}

# Every read of a secret's value, and Cloud SQL's data reads, among them the
# pgaudit entries, are recorded; no member is exempt.
resource "google_project_iam_audit_config" "data_read" {
  for_each = toset(["cloudsql.googleapis.com", "secretmanager.googleapis.com"])

  project = var.project_id
  service = each.value
  audit_log_config {
    log_type = "DATA_READ"
  }
}

# The ops job's own 7-year record (ADR-0220, "Built in PT-10a12b"): its runs
# and the audit entries that start, change or delete it, the same 2557 days,
# unlocked and never destroyed by an apply, like vtv-records.
resource "google_logging_project_bucket_config" "ops_records" {
  project         = var.project_id
  location        = var.region
  bucket_id       = "vtv-ops-records"
  retention_days  = 2557
  locked          = false
  deletion_policy = "PREVENT"
}

resource "google_logging_project_sink" "ops_records" {
  name = "vtv-ops-records"
  destination = join("/", [
    "logging.googleapis.com/projects", var.project_id, "locations", var.region,
    "buckets", google_logging_project_bucket_config.ops_records.bucket_id,
  ])
  filter = "resource.type = \"cloud_run_job\" AND resource.labels.job_name = \"vtv-ops-job\""

  exclusions {
    name   = "vtv-token-urls"
    filter = "httpRequest.requestUrl : \"token=\""
  }
}

# What the ops job's runners may read (6.10): a view's filter names only a
# source, a resource type and a log, so the view sits on the ops job's own
# bucket, which holds nothing else, and a runner reads the run's receipt and
# no other log (ADR-0220 Decision 8). Each runner's access is runners.tf's.
resource "google_logging_log_view" "ops" {
  name = "vtv-ops"
  bucket = join("/", [
    "projects", var.project_id, "locations", var.region,
    "buckets", google_logging_project_bucket_config.ops_records.bucket_id,
  ])
  filter = "resource.type = \"cloud_run_job\""
}

# Cloud Run's logs, which hold email and client addresses, kept 30 days in
# the region (Q5(b)), not in Google's global _Default bucket: the same filter
# routes them here and excludes them from _Default. Cloud SQL's own logs are
# not routed (ADR-0217 Decision 5).
resource "google_logging_project_bucket_config" "app_logs" {
  project        = var.project_id
  location       = var.region
  bucket_id      = "vtv-app-logs"
  retention_days = 30
  locked         = false
}

resource "google_logging_project_sink" "app_logs" {
  name = "vtv-app-logs"
  destination = join("/", [
    "logging.googleapis.com/projects", var.project_id, "locations", var.region,
    "buckets", google_logging_project_bucket_config.app_logs.bucket_id,
  ])
  filter = "resource.type = \"cloud_run_revision\" OR resource.type = \"cloud_run_job\""

  exclusions {
    name   = "vtv-token-urls"
    filter = "httpRequest.requestUrl : \"token=\""
  }
}

resource "google_logging_project_exclusion" "app_logs" {
  name   = "vtv-app-logs"
  filter = "resource.type = \"cloud_run_revision\" OR resource.type = \"cloud_run_job\""
}

# No request log whose own address holds a signed token is kept (C-14).
resource "google_logging_project_exclusion" "token_urls" {
  name   = "vtv-token-urls"
  filter = "httpRequest.requestUrl : \"token=\""
}
