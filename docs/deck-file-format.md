# Ankitron deck file format

Ankitron imports and exports decks as a single `.json` file. The format is
simple enough to write by hand or generate from another app. This document explains the structure with examples.

## The big picture

A deck file is **one JSON object** with three keys:

```json
{
  "deckName": "Spanish",
  "exportedAt": "2026-01-01T00:00:00.000Z",
  "notes": []
}
```

| Field        | Type     | Required | Meaning                                                        |
| ------------ | -------- | -------- | ------------------------------------------------------------- |
| `deckName`   | string   | yes      | Name of the deck the cards belong to.                         |
| `exportedAt` | string   | no\*     | When the file was created, as an ISO 8601 timestamp.          |
| `notes`      | array    | yes      | The list of notes (cards). May be empty.                      |

\* `exportedAt` is written on export and is informational. You can include it
when creating a file by hand, but it isn't required for import.

> A "note" is Anki's term for a single piece of content. One note can produce
> one or more cards (for example, the "Basic (and reversed card)" type makes two
> cards from one note). For most purposes, one note = one card.

## A note

Each entry in `notes` looks like this:

```json
{
  "modelName": "Basic",
  "fields": {
    "Front": "What is the capital of France?",
    "Back": "Paris"
  },
  "tags": ["geography", "europe"]
}
```

| Field       | Type             | Required | Meaning                                                                 |
| ----------- | ---------------- | -------- | ----------------------------------------------------------------------- |
| `modelName` | string           | yes      | The Anki note type, e.g. `"Basic"` or `"Cloze"`.                        |
| `fields`    | object           | yes      | Map of field name → text. The field names depend on the note type.      |
| `tags`      | array of strings | yes      | Tags for the note. Use `[]` for none.                                   |
| `noteId`    | number           | no       | Anki's internal note ID. Present on exports; **omit it for new cards**. |
| `deck`      | string           | no       | The note's deck path (used for subdecks — see below).                   |
| `cardDecks` | array of strings | no       | Advanced: per-card deck paths. You rarely need this by hand.            |
| `mod`       | number           | no       | Last-modified time. Set automatically; don't write this by hand.        |

To create new cards, the only fields you need are `modelName`, `fields`, and
`tags`.

## Examples by note type

### Basic

`Basic` cards have a `Front` and a `Back`:

```json
{
  "modelName": "Basic",
  "fields": {
    "Front": "What year did the Berlin Wall fall?",
    "Back": "1989"
  },
  "tags": ["history"]
}
```

### Cloze

`Cloze` cards have a `Text` field with `{{c1::...}}` deletions, plus an optional
`Back Extra`:

```json
{
  "modelName": "Cloze",
  "fields": {
    "Text": "The capital of {{c1::Japan}} is {{c2::Tokyo}}.",
    "Back Extra": "Both are commonly tested."
  },
  "tags": ["geography"]
}
```

Each `{{c1::...}}`, `{{c2::...}}` group becomes its own card.

## Subdecks

If you want cards to land in a subdeck, add a `deck` field with the full path,
using `::` to separate levels:

```json
{
  "modelName": "Basic",
  "fields": { "Front": "ser vs estar", "Back": "permanent vs temporary" },
  "tags": [],
  "deck": "Spanish::Grammar"
}
```

On import, Ankitron creates the subdeck if it doesn't already exist. Notes
without a `deck` field go into the deck you choose at import time.

## A complete example

```json
{
  "deckName": "Spanish",
  "exportedAt": "2026-01-01T00:00:00.000Z",
  "notes": [
    {
      "modelName": "Basic",
      "fields": {
        "Front": "the house",
        "Back": "la casa"
      },
      "tags": ["nouns"]
    },
    {
      "modelName": "Basic",
      "fields": {
        "Front": "to eat",
        "Back": "comer"
      },
      "tags": ["verbs"],
      "deck": "Spanish::Verbs"
    },
    {
      "modelName": "Cloze",
      "fields": {
        "Text": "Yo {{c1::como}} una manzana.",
        "Back Extra": "comer = to eat"
      },
      "tags": ["verbs"]
    }
  ]
}
```

Save this as something like `spanish.json` and import it from Ankitron.

## How import handles existing cards

- Leave out `noteId` when creating new notes by hand. Each ID in a file must
  be a unique positive integer. Field values and tags must be strings.
- Importing into a new or different deck adds notes and ignores source IDs.
  Duplicate notes in the target deck are skipped.
- When importing back into the original deck, Ankitron checks that the note
  type matches, the imported fields exist and every card belongs to that
  deck or a subdeck. It reports conflicts and leaves those notes alone.
  An ID that no longer exists is treated as a new note.
- Updates merge tags and preserve existing tags, including `leech` and `marked`.
- If the live note is newer or either modification time (`mod`) is missing,
  Ankitron asks before overwriting. **Overwrite anyway** retries only those
  notes. If a note changes, moves or disappears while the confirmation is
  open, Ankitron skips it and reports the conflict.
