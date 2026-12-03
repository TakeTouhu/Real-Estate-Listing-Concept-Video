# API Changes — PT-10a11

The load balancer: one global entrance, HTTPS only, the `run.app`
address off (ADR-0219, "Built in PT-10a11"). Production readiness,
part 2. **No API change**: no route, request, response, stored value,
permission or migration changes, and no application code. What
changes is the infrastructure code, the policy engine, the preflight,
their lists and their tests. Nothing is applied, deployed or pushed.
The repository keeps no OpenAPI file; this summary is the change
record.

## The code

- `infra/tofu/load-balancer.tf` (new), each resource
  `count = var.workloads ? 1 : 0`:
  - `google_compute_region_network_endpoint_group.web`, the
    serverless NEG `vtv-web-neg` in the region, naming the service.
  - `google_compute_backend_service.web`, `vtv-web-backend`:
    `EXTERNAL_MANAGED`, `enable_cdn = false`, logging off, the NEG
    its one backend, draining 300 s (V8b).
  - `google_compute_url_map.web`, `vtv-web`: every request to the
    backend.
  - `google_compute_url_map.redirect`, `vtv-web-redirect`: a redirect
    to HTTPS on the same host and path, the query kept.
  - `google_compute_ssl_policy.web`, `vtv-web-tls`: `MODERN`, at
    least TLS 1.2.
  - `google_compute_managed_ssl_certificate.web`, `vtv-web-cert`:
    Google-managed, for `var.domain`.
  - `google_compute_target_https_proxy.web`, `vtv-web-https`: the
    map, the certificate, the policy, early data off, keep-alive
    610 s (V7).
  - `google_compute_target_http_proxy.redirect`, `vtv-web-http`: the
    redirect map, keep-alive 610 s (V7b).
  - `google_compute_global_address.web`, `vtv-web-address`, Google's
    external default.
  - `google_compute_global_forwarding_rule.https` and `.http`, both
    `EXTERNAL_MANAGED` on that address: 443 to the HTTPS proxy, 80 to
    the HTTP proxy.
- `infra/tofu/web.tf`: the service writes `default_uri_disabled =
  true` and `invoker_iam_disabled = true`.
- `infra/tofu/outputs.tf`: `web_address`, the address the owner's DNS
  points `var.domain` at; null with `workloads` off.
- No new input: `domain` is PT-10a1's, `app.example.com` in the
  fixture.

## The owner's list

`infra/approved-values.json` gains six entries citing ADR-0219
Decision 10: V7 and V7b, 610; V8, `timeout_sec` 3600, `fixed`; V8b,
300; V9, the HTTPS map's retry policy, absent; V10, the backend's
outlier detection, absent. V11, no Cloud Armor rate rule, is no time
field: P4 holds it.

## The engine

The eight new types are on `resource-types.json`, their fields on
`schema-fields.json`, regenerated, and each time-like field is on
`time-fields.json` or `not-time.json`. The backend's `cdn_policy`
cache times, which Google plans unknown with CDN off, are on
`not-time.json`.

- **P4** (new) refuses, written or planned:
  - a load balancer resource other than the entrance's, or one not
    planned exactly once with `workloads` on, or planned with it off;
  - the service's ingress other than the load balancer's, its
    `run.app` address or its invoker check on;
  - a NEG not serverless, with another kind of target, or with a
    `cloud_run` `tag` or `url_mask`;
  - a backend not `EXTERNAL_MANAGED`, with CDN or logging on, more
    than one backend, a Cloud Armor policy, a request header, a
    health check, outlier detection, a `cdn_policy`, `iap` or
    `security_settings` (both can hold a client secret or a key);
  - any route or `header_action` on the HTTPS map but its backend;
  - on the redirect map a backend, a route, a `header_action`, or
    another host or path;
  - a backend service named by either forwarding rule;
  - an SSL policy other than `MODERN` at TLS 1.2, early data on, a
    certificate map or mutual TLS;
  - a certificate naming anything but `var.domain`;
  - an address other than Google's external default;
  - a forwarding rule other than 443 and 80, each on its proxy and
    the address;
  - a link between them written as anything but a reference to its
    one resource;
  - anywhere, a domain mapping, a Cloud Run invoker binding, a
    backend bucket or a Cloud Armor policy.
- **P13** refuses a Compute resource planned with no region,
  location or zone unless its type is the network's, the peered
  range's or one of the load balancer's global types (Q5(a)).
- **P7** reads the six entries.

It prints `Policies passed: P1, P2, P3, P4, P5, P6, P7, P9, P10, P12,
P13, P14, P15, P16.`

## The preflight

`infra/policy/preflight.ts` passes the line `backend {`, with no
label, one level inside a `google_compute_backend_service` resource:
the backend service's NEG, not OpenTofu's state backend. Every other
`backend` block stays refused.

## The CI job

`infrastructure`, unchanged: it plans the fixture, now with the load
balancer, runs the engine, and refuses the new negative fragment
`second-entrance` by P4 alone. Still 12 checks.

## Tests

- `tests/infra/policy.test.ts`: the good plan with the load balancer;
  each P4 case, the invoker bindings refused by P4 and P6, P13's
  global cases and P7's six entries.
- `tests/infra/preflight.test.ts`: the backend service's `backend`
  passes, and each other `backend` is refused.
