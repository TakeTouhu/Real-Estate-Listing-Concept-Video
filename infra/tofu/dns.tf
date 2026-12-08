# The database's private name (PT-11b6b; P15): under Google's shared CA the
# server certificate names the instance's DNS name, so a strict address dials
# that name. Google gives a private services access instance a name ending in
# sql-psa.goog. among its dnsNames and says to set up its resolution in a
# private zone of the VPC network. One private zone, its name that one name
# alone, seen only from our network, with no forwarding, peering or public
# view, and one A record at it holding the instance's private IP. Both exist
# with the instance, whatever var.workloads is. No TTL is written: its value
# is the owner's (P7), so the provider's own handling applies until then.
resource "google_dns_managed_zone" "database" {
  name       = "vtv-database"
  visibility = "private"

  dns_name = one([
    for entry in google_sql_database_instance.main.dns_names : entry.name if endswith(entry.name, ".sql-psa.goog.")
  ])

  private_visibility_config {
    networks {
      network_url = google_compute_network.this.id
    }
  }
}

resource "google_dns_record_set" "database" {
  managed_zone = google_dns_managed_zone.database.name
  name         = google_dns_managed_zone.database.dns_name
  type         = "A"
  rrdatas      = [google_sql_database_instance.main.private_ip_address]
}
