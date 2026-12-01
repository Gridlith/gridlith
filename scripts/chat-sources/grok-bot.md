# Import the local Grok Bot roster

Run the collector on the Mac signed into Grok Bot. Use the scope file for the Gridlith account that should receive the rows.

```sh
python3 scripts/chat-sources/grok-bot.py \
  --scope-file "$HOME/Library/Application Support/Gridlith/portfolio.json" \
  --output-dir "${TMPDIR:-/tmp}"
```

The printed path points to a new owner-only fragment for the external chat inventory. Each visible bot has its own project. A source that explicitly reports a pending response sets that row to attention. Other activity is unknown. Unread messages alone do not establish a blocking request.

The collector reads the current account slot and that account’s cached roster locally. It copies the bot identifier, name and last activity time. Message previews, profile fields, permissions and transcripts stay out of the fragment. Run it again after the roster changes. An unsupported local store version stops the import before publishing an output file.
