# Fake inputs for CI's offline plan, never a choice (ADR-0212 Decision 2).
# Google refuses a project id holding "google" (inferred), the region name
# is not a real one, the domain is under RFC 2606's example.com, and the
# runner is no one.
project_id  = "offline-google-ci"
region      = "zz-offline1"
domain      = "app.example.com"
environment = "staging"
ops_runners = ["user:runner@example.com"]
