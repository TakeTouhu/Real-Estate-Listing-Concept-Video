# The alert email channels (ADR-0223 Decision 8, "Built in PT-10b3"; P17).
# With workloads on, one email channel for each of var.alert_recipients, the
# owner's answer written at G1 in the input file outside this repository;
# with it off, none. Each address comes from the input and count.index
# alone, never a literal; counted, never for_each, so no address is ever
# part of a resource's address. Email only: any other kind of channel needs
# a new record approved under ADR-0054 Decision 7 (ADR-0223 Decision 4).
# Nothing is applied before G1, which reads whether creating one sends mail.
resource "google_monitoring_notification_channel" "alert" {
  count        = var.workloads ? length(var.alert_recipients) : 0
  display_name = format("vtv-alerts-%d", count.index + 1)
  description  = "VTaVision alerts by email"
  type         = "email"
  labels = {
    email_address = var.alert_recipients[count.index]
  }
}
