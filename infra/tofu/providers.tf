# The provider is given the project and region alone. CI gives it no
# credential: a fixed dummy token that reaches nothing, in a step with no
# network (ADR-0212 Decision 5).
provider "google" {
  project = var.project_id
  region  = var.region
}
