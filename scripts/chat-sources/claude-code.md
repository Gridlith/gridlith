# Import local Claude Code sessions

Run this one-shot collector on the Mac that owns the Claude Code sessions. Use Python 3.8 or later and the portfolio for the Gridlith account that should receive the rows.

```sh
python3 scripts/chat-sources/claude-code.py \
  --scope-file "$HOME/Library/Application Support/Gridlith/portfolio.json" \
  --output-dir "${TMPDIR:-/tmp}"
```

The command prints the path to a new owner-only fragment. Supply that fragment to the external chat inventory import. Running the collector leaves the board and previous fragments intact.

The collector includes top-level sessions updated within the last 30 days and interactive sessions whose registered process and start time match. It reads declared session names and titles locally. Project groups use the working directory basename and a stable hash of its path. Transcript text, tool results, full directory paths, process details and credentials stay out of the fragment. A file-only session has unknown activity and no Focus target. Collect again to capture newer sessions and status changes.
