# Fake inputs for CI's offline plan, never a choice (ADR-0212 Decision 2).
# Google refuses a project id holding "google" (inferred), the region name
# is not a real one, the domain is under RFC 2606's example.com, and the
# runner is no one. The Cloud SQL sizes equal Q12's recommended ones but are
# a fixture, not G1's input.
project_id            = "offline-google-ci"
region                = "zz-offline1"
domain                = "app.example.com"
environment           = "staging"
ops_runners           = ["user:runner@example.com"]
sql_tier              = "db-custom-1-3840"
sql_availability_type = "ZONAL"
sql_disk_gb           = 20
