---
"@jessepomeroy/crm-api": minor
---

Record sales tax on orders. `orders.create` accepts an optional `tax` in minor
units, validated as a nonnegative safe integer no greater than `total`, and
stores it on the order. Item prices stay pre-tax and `total` includes the tax.
`orders.lookupForCustomer` returns `tax` so the customer order-status page can
show it as its own row. The field is additive: existing orders and callers that
omit it are unchanged, and dashboard revenue totals still record the paid gross.
