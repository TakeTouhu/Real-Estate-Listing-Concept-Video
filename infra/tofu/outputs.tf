# What G1 compares with the project's enabled services (ADR-0212 Decision 6).
# No output holds a secret.
output "enabled_services" {
  description = "The Google APIs this code enables."
  value       = sort([for service in google_project_service.this : service.service])
}

# The load balancer's address, where the owner's DNS points var.domain (T2);
# null with workloads off.
output "web_address" {
  description = "The load balancer's global address."
  value       = one(google_compute_global_address.web[*].address)
}
