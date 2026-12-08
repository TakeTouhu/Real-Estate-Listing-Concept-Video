# Fake inputs for CI's offline plan, never a choice (ADR-0212 Decision 2).
# Google refuses a project id holding "google" (inferred), the region name
# is not a real one, the domain is under RFC 2606's example.com, and the
# runner and the two alert recipients are no one (ADR-0223). The Cloud SQL
# and web service sizes equal Q12's recommended ones but are a fixture, not
# G1's input. The images are in the fake project's registry path, as P11
# requires, with digests of zeros; the mail settings are under example.com;
# and workloads is on, so the web service, the load balancer, the jobs and
# the alert channels are planned and checked (ADR-0219, ADR-0220,
# ADR-0223). CI plans workloads off as well, from a second file it writes.
# first_deployment_checks is on too, so the check job is planned and
# checked; with workloads off it is not planned (ADR-0230).
# An image's line is wider than the code's: a tfvars value is one literal.
project_id            = "offline-google-ci"
region                = "zz-offline1"
domain                = "app.example.com"
environment           = "staging"
ops_runners           = ["user:runner@example.com"]
alert_recipients      = ["alerts@example.com", "alerts-2@example.com"]
sql_tier              = "db-custom-1-3840"
sql_availability_type = "ZONAL"
sql_disk_gb           = 20
workloads             = true
web_image             = "zz-offline1-docker.pkg.dev/offline-google-ci/vtv-images/web@sha256:0000000000000000000000000000000000000000000000000000000000000000"
clamav_image          = "zz-offline1-docker.pkg.dev/offline-google-ci/vtv-images/clamav@sha256:0000000000000000000000000000000000000000000000000000000000000000"
migrate_image         = "zz-offline1-docker.pkg.dev/offline-google-ci/vtv-images/migrate@sha256:0000000000000000000000000000000000000000000000000000000000000000"
ops_image             = "zz-offline1-docker.pkg.dev/offline-google-ci/vtv-images/ops@sha256:0000000000000000000000000000000000000000000000000000000000000000"
secret_versions = {
  database-server-ca     = "1"
  database-url-migrate   = "1"
  database-url-ops       = "1"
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
first_deployment_checks       = true
checks_image                  = "zz-offline1-docker.pkg.dev/offline-google-ci/vtv-images/checks@sha256:0000000000000000000000000000000000000000000000000000000000000000"
