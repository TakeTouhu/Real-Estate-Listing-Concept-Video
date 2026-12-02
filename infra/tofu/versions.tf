# The pinned tool and its one provider (ADR-0212 Decision 1). No backend
# block: CI plans on the local backend, and G1 gives the backend from
# outside the repository (Decision 3). infra/policy/preflight.ts holds this
# block word for word, before the provider is fetched.
terraform {
  required_version = "1.13.11"

  required_providers {
    google = {
      source  = "registry.opentofu.org/hashicorp/google"
      version = "8.12.0"
    }
  }
}
