# Publishing cascadegraph-measure with Homebrew

Users install with `brew install elusiveparadox/tap/cascadegraph-measure`.
Homebrew reads that formula from a separate public repository,
`ElusiveParadox/homebrew-tap`. The formula downloads a prebuilt binary from a
GitHub release of this repository.

## Once: create the tap

```sh
gh repo create ElusiveParadox/homebrew-tap --public --add-readme
git clone https://github.com/ElusiveParadox/homebrew-tap
```

## For each version

1. Set `version` in `tools/cascadegraph-measure/Cargo.toml`, run `cargo build`
   there so `Cargo.lock` follows, and merge to `main`.
2. Tag that commit. The **Release measuring tool** workflow builds both Mac
   binaries and creates the release with the finished formula.

   ```sh
   git switch main && git pull
   git tag measure-v0.3.0 && git push origin measure-v0.3.0
   ```

3. When the workflow has finished, copy the formula into the tap:

   ```sh
   cd homebrew-tap
   gh release download measure-v0.3.0 -R ElusiveParadox/cascadegraph \
     -p cascadegraph-measure.rb -D Formula --clobber
   git add Formula && git commit -m "cascadegraph-measure 0.3.0" && git push
   ```

4. Check it as a user would:

   ```sh
   brew install elusiveparadox/tap/cascadegraph-measure
   cascadegraph-measure --version
   ```

The web page shows the `brew install` line as soon as it is deployed, and the
line works only after step 3.

## Try a build before publishing

```sh
TARGETS=aarch64-apple-darwin BASE_URL="file://$PWD/dist" ./packaging/homebrew/build-release.sh
```

This writes the archive and formula to `dist/`. Use `x86_64-apple-darwin` on an
Intel Mac. Homebrew installs only from a tap, so copy the formula into a
temporary one (`brew tap-new you/test`, then `brew trust you/test`), and
`brew untap you/test` afterwards. These commands turn on Homebrew's developer
mode; `brew developer off` restores the default.
