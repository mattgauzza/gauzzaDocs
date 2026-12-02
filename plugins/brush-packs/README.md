# Submitting a brush pack

A brush pack is a folder of brushes that people can install from the marketplace. Packs are free, and every file in a
pack is hashed (SHA-256) so the app installs exactly what was reviewed.

## Make the pack

Put the brushes you want in your library (`gdocs brushes add`), or have them in a `.gbrush` file. Then:

```sh
gdocs brushes pack plugins/brush-packs/<id> --id <id> --name "Oil paints" --version 1.0.0 \
  --description "Thick, textured oil brushes" --author "Your name" \
  --brushes brush-one,brush-two --tags oil,paint
```

Use `--from my-brushes.gbrush` instead of `--brushes` to make the pack from a file. The folder name must be the pack
id. This writes `pack.json`, `<id>.gbrush` and a `preview.svg` drawn from your brushes, then checks the pack and tells
you about any problems. It checks the id, folder name and versions before it writes anything. Run it again to update the pack; it never deletes your other files.

Try it first with `gdocs brushes get plugins/brush-packs/<id>`, then `gdocs brushes remove <id>` so the marketplace copy can install later.

## What the check requires

- The pack id is the folder name, and is letters, digits, `-` or `_` (up to 64).
- `version` looks like `1.2.3`. `name`, `description`, `author` and `icon` are filled in. `tags` is a list.
- The `.gbrush` file is under 1 MB and every brush in it is valid (a brush with a mistake is a problem, not skipped),
  with each brush id used once.
- `preview.svg` is exactly the picture gauzzaDocs draws for your brushes (byte for byte), so it can't hold anything
  else, and is under 512 KB. Don't edit it by hand; run `gdocs brushes pack` again after any change to the brushes or
  to gauzzaDocs. The pack's icon is a default brush icon.
- No file in the pack is a link to another file.

## Submit it

1. Run `npm run marketplace` to add the pack to `plugins/marketplace.json` with a hash for every file.
2. Open a pull request with your pack folder and the updated marketplace files.
3. The checks run the same pack check, and `npm run marketplace:check` must pass.
