# Fake inputs for CI's offline plan, never a choice (ADR-0212 Decision 2).
# Google refuses a project id holding "google" (inferred), the region name
# is not a real one, the domain is under RFC 2606's example.com, and the
# runner is no one. The Cloud SQL and web service sizes equal Q12's
# recommended ones but are a fixture, not G1's input. The images are under
# the reserved ci.invalid with digests of zeros, the mail settings are under
# example.com, and workloads is on, so the web service is planned and checked
# (ADR-0219).
project_id            = "offline-google-ci"
region                = "zz-offline1"
domain                = "app.example.com"
environment           = "staging"
ops_runners           = ["user:runner@example.com"]
sql_tier              = "db-custom-1-3840"
sql_availability_type = "ZONAL"
sql_disk_gb           = 20
workloads             = true
web_image             = "ci.invalid/web@sha256:0000000000000000000000000000000000000000000000000000000000000000"
clamav_image          = "ci.invalid/clamav@sha256:0000000000000000000000000000000000000000000000000000000000000000"
secret_versions = {
  database-url-web       = "1"
  healthcheck-api-token  = "1"
  mfa-secret-key         = "1"
  session-secret         = "1"
  smtp-password          = "1"
  smtp-user              = "1"
  storage-signing-secret = "1"
}
forwarded_for_trusted_entries = 1
smtp_host                     = "smtp.example.com"
smtp_port                     = 587
smtp_tls                      = "starttls"
smtp_ehlo_name                = "app.example.com"
email_from                    = "noreply@example.com"
web_cpu                       = "1"
web_memory                    = "1Gi"
clamav_cpu                    = "1"
clamav_memory                 = "3Gi"
web_min_instances             = 0
web_max_instances             = 10
web_concurrency               = 20
web_cpu_always_allocated      = false
