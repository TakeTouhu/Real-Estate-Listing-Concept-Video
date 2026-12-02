# The network (ADR-0215 Decision 1): one VPC with no automatic subnets, one
# subnet in the region for Cloud Run's Direct VPC egress, and a reserved range
# peered with Google's service network for Cloud SQL's private IP. No
# firewall rule and no NAT: Cloud Run is to send only private ranges into the
# VPC, so mail leaves by Cloud Run's own path. Names and ranges are the CTO's
# constants; G1 checks that the ranges are free and large enough.
resource "google_compute_network" "this" {
  name                    = "vtv-network"
  auto_create_subnetworks = false
  routing_mode            = "REGIONAL"
}

resource "google_compute_subnetwork" "run" {
  name          = "vtv-run-egress"
  region        = var.region
  network       = google_compute_network.this.id
  ip_cidr_range = "10.8.0.0/24"
}

resource "google_compute_global_address" "private_services" {
  name          = "vtv-private-services"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  prefix_length = 16
  network       = google_compute_network.this.id
}

resource "google_service_networking_connection" "private_services" {
  network                 = google_compute_network.this.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.private_services.name]
}
