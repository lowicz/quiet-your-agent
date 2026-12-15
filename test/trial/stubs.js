import fs from 'node:fs';
import path from 'node:path';

export function stubs(dir, names) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of names) {
    // A program the add-on starts is replaced by one that only writes down what it was asked.
    // QYA_STUB_DELAY (seconds) makes a stand-in as slow as the real tool can be.
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n[ -n "$QYA_STUB_DELAY" ] && sleep "$QYA_STUB_DELAY"\nprintf '%s %s\\n' "$(basename "$0")" "$*" >> "$QYA_STUB_LOG"\ncat >/dev/null 2>&1 </dev/null\nexit 0\n`, { mode: 0o755 });
  }
}
