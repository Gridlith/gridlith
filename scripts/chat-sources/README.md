# Publish local chat sources

Use metadata snapshots for the same local portfolio. Each snapshot contains the source chat IDs, display titles, last activity timestamps and available project or workstream information. The Claude Desktop snapshot can be prepared from the signed-in app’s Chats and tasks view. Preserve the conversation or Cowork link from the list and use the displayed activity time. Mark activity stale when the source has no current status.

Run the publisher with all three snapshots whenever you refresh these sources. An empty snapshot clears its source. The publisher verifies that the snapshots belong to the current portfolio and replaces the local inventory atomically. Publication copies the supported chat and grouping metadata fields. Additional fields such as previews, file paths and transcript payloads are discarded. Snapshots and the Gridlith directory must be private to the current account.

```sh
python3 scripts/chat-sources/publish.py \
  --directory "$HOME/Library/Application Support/Gridlith" \
  --grok-bot "$grok_snapshot" --claude-desktop "$desktop_snapshot" \
  --claude-code "$code_snapshot"
```

Open **All chats** to see imported sessions whose activity is unknown. **Active chats** uses the same activity filter as the built-in sources. Claude Desktop chats with a registered conversation or Cowork URL support Focus and Close in Chrome.

The Mac client can poll the existing inventory for live evidence. A refresh checks the active Grok roster for previously imported bots and reads Claude Code’s interactive session registry. A matching process ID and start time establish an open Claude Code session, including sessions opened since the initial import. A Grok bot awaiting an answer also has explicit open evidence. A successful observation clears that evidence when a registered session closes or a bot stops awaiting a response. The refresh reads no Claude transcripts. Claude Desktop retains the timestamp of its imported snapshot. An unavailable source retains its previous rows and observation time.
