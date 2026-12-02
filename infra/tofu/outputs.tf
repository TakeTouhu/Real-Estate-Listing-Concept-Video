# What G1 compares with the project's enabled services (ADR-0212 Decision 6).
# No output holds a secret.
output "enabled_services" {
  description = "The Google APIs this code enables."
  value       = sort([for service in google_project_service.this : service.service])
}
