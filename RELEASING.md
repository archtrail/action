# Releasing

The action is released from tags. `archtrail/action@v0` is a moving major tag; `v0.3.0` and friends are fixed.

## Cutting a release

1. Merge the changes to `main`; CI must be green.
2. Tag the new version and move the major tag to it:

   ```sh
   git switch main && git pull
   git tag -a v0.4.0 -m "v0.4.0: <summary>"
   git tag -f v0 v0.4.0
   git push origin v0.4.0
   git push -f origin v0
   ```

3. On GitHub, **Draft a new release** from the new tag (`v0.4.0`, not `v0`), with the changes as notes.
4. Under **Release Action**, tick **Publish this Action to the GitHub Marketplace**, pick the categories (primary: *Code review*, secondary: *Continuous integration*) and publish once the metadata check says "Everything looks good!".

## GitHub Marketplace

Only the root [`action.yml`](action.yml) ("archtrail diff") is listed. `comment`, `cleanup`, `report` and `pages` are sub-folder actions: they are used as `archtrail/action/comment@v0` and so on, and the listing's README documents them.

Once per account, before the first listing:

- the publishing account has two-factor authentication on;
- the organization owner accepts the GitHub Marketplace Developer Agreement (the publish checkbox stays disabled until then).

Every later release keeps the listing only if its box is ticked again. To unlist, untick it on each release.

The listing's name is the `name` in `action.yml`; changing it changes the listing's URL, so leave it as is.
