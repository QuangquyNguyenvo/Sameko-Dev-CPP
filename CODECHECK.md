# CodeCheck

Open a C or C++ file and click **CODECHECK** next to **Problems** and **Tests**. The panel checks the active editor, including unsaved changes. Click an issue, a function, or a maximum to jump to its source. In a split editor, the panel follows the focused pane.

- Choose **Run → Full Check** to check again. The same action is available in the editor context menu and in the panel.
- Move the tab like any other panel. To bring back a closed tab, use **View → CodeCheck**.
- Open the gear menu to edit the rules. **Save** applies changes to existing results. **Cancel** discards the draft.
- **Live checks** are off by default. Turn them on to refresh after a typing pause (500 ms by default). With live checks off, edits clear stale results. Reopen the panel or run **Full Check** to refresh.

Analysis runs locally in a worker. It requires no compiler or network connection and does not block builds. CodeCheck uses its own editor markers and keeps compiler diagnostics separate. The list shows 100 rows at a time. The editor marks up to 500 issues, while the report and optional scoring include all findings.

## Rules and presets

| Preset | Complexity | Code lines | Depth | Parameters | Risky calls |
| --- | ---: | ---: | ---: | ---: | --- |
| Standard (default) | 20 | 100 | 4 | 7 | On |
| Competitive | 25 | 150 | 5 | 8 | Off |

Both presets check for assignments in `if` conditions, suspicious empty statements and chained comparisons. You can also enable missing braces, PascalCase function names and trailing whitespace. Each rule has an on/off switch and a severity.

The standard risky function list contains `gets`, `strcpy`, `strcat`, `sprintf`, `vsprintf`, `wcscpy` and `wcscat`. Add names separated by commas or spaces, or choose **Custom only** to replace the list. CodeCheck matches ordinary calls with no qualifier, a global qualifier or `std::`. A name match can also flag a user-defined overload.

**Enable scoring** is optional and off in both presets. Each metric can deduct points once per file, at its maximum. Other rules can deduct points per occurrence. All violations remain visible, including ties. Leave the last complexity deduction blank to display `?` when the maximum exceeds the last limit. Enter zero for no deduction.

## Sharing rules

Use **Export JSON** to save the current draft. The file contains the rules, thresholds, call list and scoring. Live checks, delay and editor markers stay local.

Use **Import JSON** to preview a file, then **Save** to apply it. The preset menu remembers the most recently imported profile across restarts. Switching back to it restores the original file values. Export edits to keep them as a separate profile. **Reset to Defaults** followed by **Save** clears the remembered profile.

Profiles are UTF-8 JSON files up to 64 KiB. The required fields are `format`, `version` and `name` (1–80 characters). Omitted rules use Standard defaults. This example checks for missing braces and limits nesting to three levels.

```json
{
  "format": "sameko-codecheck",
  "version": 1,
  "name": "Readability",
  "rules": {
    "braces": { "enabled": true, "severity": "warning" },
    "depth": { "limit": 3 }
  }
}
```

Export a complete profile to see all rule IDs and fields. The metric can be `cc` or `cca`. Choose `standard` or `none` for `callList` and put additional function names in `extraCalls`. Rule limits are integers from 1 to 9999. Severity can be `info`, `warning` or `error`. Points are integers from 0 to 100.

When editing `bands`, supply four entries. The first three upper bounds are inclusive and strictly increasing. The first equals the complexity limit and has zero points. The last has a `null` upper bound and allows `null` points for an unknown deduction. Invalid files leave the current draft unchanged.

## How metrics are counted

- Each function starts at 1. Each `if` (including `else if`), loop, `catch`, ternary expression and logical AND or OR adds 1. **CC** adds 1 per `case`. **CCA** adds 1 per `switch`. Neither counts `default`. Lambdas have their own complexity.
- Function length counts nonblank body lines containing code, excluding the first line of the definition. Comment-only lines are skipped. Braces on their own lines count.
- Depth tracks nested control structures. Consecutive `else if` clauses share a level.
- Tree-sitter parses the source without expanding macros. All conditional compilation branches are included. An incomplete parse can skip functions and makes deductions uncertain.

## Development

The Monaco build step runs `scripts/build-code-check.js` to stage the local WebAssembly parser, C++ grammar and licenses. Run `npm ci` and `npm start` as usual.

- `node test/run.js unit "code check"` checks parsing, rule evaluation, profile validation and scoring.
- `node test/run.js gui "code check"` exercises the editor, worker and settings on a temporary profile.
