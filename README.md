# solara-meta

Game metadata for the Solara launcher: Minecraft and Fabric version files (`meta/`) and
Solara's version list, version art and mod lists (`data/`).

The Minecraft files point at Mojang's servers and the Fabric libraries at Fabric's maven and
Maven Central, so the launcher downloads the game from the official sources.

To pick up new Minecraft or Fabric versions, run `node tools/mirror.js` and push.
The first copy was taken from Polyfrost's public metadata servers.
