# octadash

Monitoring as code for [Octadash](https://octadash.com): keep your products,
monitors, alert rules and channel settings in `octadash.yml`, see what it
would change, and apply it from your machine or CI.

```sh
export OCTADASH_URL=https://octadash.example.com
export OCTADASH_TOKEN=oct_...   # Octadash settings > AI apps > Manual token (advanced)

npx octadash pull    # write octadash.yml from what exists
npx octadash plan    # what the file would change
npx octadash apply   # show the plan, then change it
```

```yaml
version: 1
products:
  - name: Pagebird
    slo: 99.9
    monitors:
      - name: Site
        kind: site
        url: https://pagebird.example
        keyword: Pagebird
      - name: Nightly backup
        kind: heartbeat
        daily_at: "03:00"
    rules:
      monitor_down:
        level: emergency
        channels: [Ops]
channels:
  - name: Ops
    enabled: true
```

A field left out keeps its current value. Nothing is deleted without
`--prune`, and products and channels never are. Channel secrets stay in the
panel. `${NAME}` reads an environment variable.

| Option              | What                                                                                                     |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| `-f, --file <path>` | The file (default `octadash.yml`, `octadash.yaml` or `octadash.json`)                                    |
| `--prune`           | Also delete the monitors, and reset the product rules, of the products in the file that it does not list |
| `-y, --yes`         | `apply` without asking (CI)                                                                              |
| `--exit-code`       | `plan` ends with 2 when there are changes                                                                |
| `--product <name>`  | `pull` one product                                                                                       |
| `--force`           | `pull` over an existing file                                                                             |
| `--json`            | The API's answer as JSON                                                                                 |

Full guide, with a GitHub Actions example:
[docs.octadash.com/use/config-as-code](https://docs.octadash.com/use/config-as-code).

MIT licensed. Needs Node 20 or later.
