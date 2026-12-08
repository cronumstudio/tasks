# Plans

Tasks is free and has no limits. Nothing in this page changes that unless you set `PLANS`.

What it does is leave the barriers in place for the day you charge — a subscription, a
free tier with caps, a one-off payment — so pricing becomes a configuration decision
instead of a hunt through the code.

## The pieces

| Piece | Where | What it is |
| --- | --- | --- |
| Catalog | `PLANS` (JSON, or the suite's catalog by name: `cronum-work`) | Which plans exist and what each one allows |
| A user's plan | grants in the suite's `entitlement_grants` | None means the default plan. With an end date, it lapses back to the default on its own |
| Changing it | the suite's `/admin` (`PUT /api/admin/users/:id/plan`) | A payment adds its own grant (see Billing) |
| Barriers | the suite's `entitlements.require(user, feature)`; for `lists.max`, `requireListRoom(user)` (server/plans.js), which counts the lists | Already placed where each limit applies |

The admin account is never limited.

## What a plan can limit

| Key | Default | Checked when… |
| --- | --- | --- |
| `lists.max` | `null` (no cap) | creating a list — web or `create_list` from Claude |
| `sharing` | `true` | sharing one of your lists — web or `share_list` |
| `attachments` | `true` | attaching photos or files |
| `storage.mb` | `null` (no cap) | attaching a photo or file, and importing a copy: what a person keeps in attachments, in MB. A file is its uploader's while it is in use and they still have its list; in the trash, or once they no longer have the list, its owner's, who is the one who can empty that trash |
| `mcp` | `true` | calling any MCP tool. The connector still connects and lists its tools; calls answer that the plan doesn't include it, so the assistant can tell the user |
| `mcp.calls_per_day` | `null` (no cap) | each MCP tool call, per person and UTC day (the suite's transport); past it, a sentence the assistant can pass on |
| `retention.days` | `null` (kept) | the sweep every six hours: by the list owner's plan, the trash and completed tasks older than that go, with their files, counting from when the owner's Pro ended. What is pending never goes |
| `assign` | `true` | turning on a list's assignments, and giving a task to someone else, by the list owner's plan. Taking it oneself is always possible, and whoever was assigned stays |
| `templates` | `true` | the category templates beyond the Supermarket's — starting a list from one, adding one to a list (web, `create_list`, `apply_category_template`) — and saving one's own. Without it they aren't offered at all, not even greyed out; one's own are kept, renamed and deleted, and offered again when the plan comes back |
| `publish` | `true` | turning on a list's public page, a read-only link anyone can open (only its owner can). The suite's catalog gives it to Free too |
| `embed` | `true` | the public page inside another website's `<iframe>`, by the owner's plan: the page asks for it whenever it is framed, and is refused (403 `embed_not_allowed`) without it. In the suite's catalog, Pro's |

Anything a plan doesn't mention, it allows. Going over a limit answers **402** with an
error code — `plan_limit` (with the plan, the limit and how many you already have) or
`plan_feature` — not a sentence. The web app writes the sentence in the person's language
("Your plan (Free) allows 4 lists and you already have 4") and shows it as a toast, and
Claude reads it back, in English, as the tool's answer. Nothing is deleted at once when
someone drops to a smaller plan: past a cap they just can't add more, and what the plan keeps
some days (`retention.days`) counts them from the day the bigger plan ended.

The hosted suite doesn't write a JSON: `PLANS=cronum-work` reads the catalog written once for
every app in suite-core's `plans.js` (Free: 20 lists, 50 MB, 90 days, no assigning, no templates
beyond the Supermarket's, 100 MCP calls a day; Pro: no caps, 5 GB, 1,000 calls; Team: Pro with 10 GB).

## Configuring

```bash
PLANS='{
  "free": { "name": "Free", "lists.max": 5, "storage.mb": 50 },
  "pro":  { "name": "Pro", "storage.mb": 5120 },
  "team": { "name": "Team", "storage.mb": 10240 }
}'
DEFAULT_PLAN=free        # optional; otherwise the first plan in PLANS
```

Give every plan its `storage.mb` (and every other limit you use): a plan that says nothing
allows everything, and someone's plan is the most generous of the ones they have, the default
plan included, so a default plan without a cap would leave everyone without one.

The catalog is validated on boot. A misspelled key (`"attachment"`), a wrong type or a
`DEFAULT_PLAN` that isn't in the catalog stops the server with a message saying what is
wrong — a typo must not silently leave a barrier open.

Until 1.50.0 the free plan was called `gratis`. The plans the admin gave under that id became
`free` on update, but a `PLANS` with a plan `gratis`, or `DEFAULT_PLAN=gratis`, stops the server
and asks for `free`: rename it in your `.env` (or wherever the install sets it).

With more than one plan, the admin panel (`/admin`, **Administration** in the account menu)
sets each person's plan, and **Settings → Plan** shows your own. With one plan (the
default), neither appears.

Via the API (admin only), the suite's routes, which keep the audit log:

- `GET /api/admin/plans` — the catalog and the default plan
- `PUT /api/admin/users/:id/plan` with `{ "plan": "pro" }`, optionally `"ends_at": "2026-12-31T23:59:59Z"`
  for a trial or a paid period; `{ "plan": null }` returns someone to the default

## Billing

Tasks sells nothing on its own: it has no billing of its own, so an install of Tasks alone never
charges anybody (and does not start with `BILLING_PROVIDER` set). In
[Cronum Work](https://github.com/cronumstudio/work) the plan and its payments are the host's, the
same in every module: a subscription gives the person a grant of its plan, as `/admin` does, and
the barriers above hold Tasks to it.

## Open questions worth deciding before charging

- **Shared lists.** Limits apply to the person acting: someone on the free plan can still
  add tasks to a list a Pro user shared with them. That is usually what you want (the
  payer invites the household), but it is a product choice.
