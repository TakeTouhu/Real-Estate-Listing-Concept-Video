# The inputs. None has a default: the real values are written at G1, in a
# file outside this repository (ADR-0212 Decision 2). A later milestone adds
# the inputs its resources use, each with no default.

variable "project_id" {
  description = "The Google Cloud project's id."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "project_id must be 6 to 30 lowercase letters, digits or hyphens, starting with a letter."
  }
}

variable "region" {
  description = "The one region every location is derived from."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[a-z]+-[a-z]+[0-9]+$", var.region))
    error_message = "region must be a region name, with no zone."
  }
}

variable "domain" {
  description = "The public host name the application is served at."
  type        = string
  nullable    = false

  validation {
    condition = (
      length(var.domain) <= 253 &&
      can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}$", var.domain))
    )
    error_message = "domain must be a lowercase host name, with no scheme, port or path."
  }
}

variable "environment" {
  description = "Names and labels only: staging or production."
  type        = string
  nullable    = false

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be staging or production."
  }
}

variable "ops_runners" {
  description = "Who may run the ops job: the owner and at most one named delegate (ADR-0207 Q1)."
  type        = list(string)
  nullable    = false

  validation {
    condition = (
      length(var.ops_runners) >= 1 && length(var.ops_runners) <= 2 &&
      length(distinct(var.ops_runners)) == length(var.ops_runners)
    )
    error_message = "ops_runners must hold one or two different principals."
  }

  validation {
    condition = alltrue([
      for runner in var.ops_runners : can(regex("^user:[^@:[:space:]]+@[^@:[:space:]]+$", runner))
    ])
    error_message = "Each of ops_runners must be one person, user:name@host."
  }
}
variable "sql_tier" {
  description = "The Cloud SQL machine tier: a dedicated-core Enterprise tier (PT-10 Q12)."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^db-custom-[1-9][0-9]*-[1-9][0-9]*$", var.sql_tier))
    error_message = "sql_tier must be a dedicated-core tier, db-custom-<vCPUs>-<MiB>."
  }
}
variable "sql_availability_type" {
  description = "Cloud SQL in one zone or two (PT-10 Q12)."
  type        = string
  nullable    = false
  validation {
    condition     = contains(["ZONAL", "REGIONAL"], var.sql_availability_type)
    error_message = "sql_availability_type must be ZONAL or REGIONAL."
  }
}
variable "sql_disk_gb" {
  description = "The Cloud SQL disk's size in GB (PT-10 Q12)."
  type        = number
  nullable    = false
  validation {
    condition     = var.sql_disk_gb >= 10 && floor(var.sql_disk_gb) == var.sql_disk_gb
    error_message = "sql_disk_gb must be a whole number of at least 10."
  }
}
