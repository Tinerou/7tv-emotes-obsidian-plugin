# 7TV Emotes for Obsidian

Use [7TV](https://7tv.app/) emotes directly inside your Obsidian notes. Type `:` and a few letters, pick an emote from the popup, and it shows up inline with your text, just like on Twitch or Discord. <img src="https://cdn.7tv.app/emote/01GEMGQ08R0005045RDHFPSRYY/1x.webp" height="20" align="absmiddle" alt="EDM" title=":EDM:"> <img src="https://cdn.7tv.app/emote/01G1GXCR380004YN3NKDRR9QHD/1x.webp" height="20" align="absmiddle" alt="wideVIBE" title=":wideVIBE:"> <img src="https://cdn.7tv.app/emote/01GEMGQ08R0005045RDHFPSRYY/1x.webp" height="20" align="absmiddle" alt="EDM" title=":EDM:">

> **New to 7TV?** 7TV is a popular emote extension used in Twitch chats. It lets streamers and viewers share custom animated and static emotes (like `:HUH:`, `:pog:`, `:KEKW:`). This plugin brings those same emotes into your notes.

## ✨ Features

- **Type-to-suggest**: start typing `:` followed by an emote name and a preview popup appears. Hit `Enter` or click to insert. <img src="https://cdn.7tv.app/emote/01FBZESCNR000A6AWCB1X558GZ/1x.webp" height="20" align="absmiddle" alt="Chatting" title=":Chatting:">
- **Per-streamer emote sets**: pick from a built-in, searchable list of about 1,800 popular Twitch streamers who have 7TV emotes, or enter the numeric Twitch ID of any channel registered on [7tv.app](https://7tv.app/).
- **Local caching**: emote images are saved to your vault, so emotes you have already used keep rendering when you are offline.
- **Inline rendering**: emotes sit inline with your text, not as separate blocks, at a size and resolution you choose.

## 📦 Installation

### From Obsidian community plugins

*Coming soon.* Once the plugin is listed: **Settings → Community plugins → Browse**, search for **7TV Emotes**, then install and enable it.

### Manual installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/Tinerou/7tv-emotes-obsidian-plugin/releases/latest).
2. Put the three files in your vault's `.obsidian/plugins/7tv-emotes/` folder (create the folder if it does not exist).
3. In Obsidian, go to **Settings → Community plugins** and turn on **7TV Emotes**.

## ⚙️ Setup

### 1. Pick a streamer

1. Open **Settings → 7TV Emotes**.
2. Select **Select streamer** and search the list, **or** paste a **numeric Twitch ID** into the field next to it.
   - This is the numeric user ID, **not** the Twitch username.
   - You can look it up with any "Twitch username to ID" converter online.
3. That's it. Start typing `:` in any note to use that channel's emotes.

### 2. About the cache folder

The plugin creates a `_7tv-emotes-cache/` folder in your vault. Here is how it fits together:

- Your notes store each emote as a small piece of HTML that links to the image on the 7TV CDN.
- When Obsidian displays a note, the plugin swaps in the copy from `_7tv-emotes-cache/` if there is one. That is what keeps emotes working offline.
- If there is no cached copy, the emote loads from the CDN and is saved to the cache in the background.

Because the note itself only holds a CDN link, the emotes still show up for someone who opens the note without the plugin, as long as they are online.

You can sync or commit the cache folder along with the rest of your vault. If you would rather not store images locally, set **Cache strategy** to **No cache** and emotes always load from the CDN.

> [!NOTE]
> **Viewing notes without the plugin.** <img src="https://cdn.7tv.app/emote/01FHNBZRW8000C3ZWT2Z63JS92/1x.webp" height="20" align="absmiddle" alt="Sadge" title=":Sadge:"> The plugin's stylesheet is what keeps emotes inline and correctly sized. In a vault without the plugin, your theme's own image styling applies, so with some themes emotes can appear larger or on their own line. Simple themes are usually fine, and it is never an issue when the plugin is installed.

## 🚀 Usage

1. In any note, type `:` followed by the start of an emote name (for example `:HU`).
2. A popup appears showing matching emotes with previews.
3. Press `Enter` (or click) to insert the one you want.
4. The text is replaced with the emote image inline.

### Example

```markdown
I can't wait to use emotes in Obsidian! :batJAM:
```

I can't wait to use emotes in Obsidian! <img src="https://cdn.7tv.app/emote/01FGYFTSB0000DR9KT6H0R2B7W/1x.webp" height="20" align="absmiddle" alt="batJAM" title=":batJAM:">

### Settings

| Setting | What it does |
| --- | --- |
| **Cache strategy** | **On-demand cache** (recommended) saves each emote the first time it is used. **No cache** always loads from the CDN. |
| **Cache actions** | **Pre-cache now** downloads the whole emote set in advance. **Clear cache** deletes the cached images. |
| **Emote size** | Inline emote height, from 0.8 to 3.0 em (default 1.5). |
| **Emote resolution** | 1x to 4x. Higher looks sharper and uses more bandwidth and disk space. |
| **Compact emote display in editor** | In Live Preview, emotes act as a single unit and show as `:name:` while the cursor is on them. |
| **Log level** | How much the plugin writes to the developer console. Only errors by default. |

### Commands

- **Cancel active pre-cache download**: stops a pre-cache that is in progress.
- **Repair emotes inserted by older versions**: rewrites emotes written by versions before 1.1.0, which could stop displaying after Obsidian restarted. Only emote markup is changed.

## 🌐 Network use

This plugin needs the internet to do its job, and it only talks to 7TV:

| Service | Why | When |
| --- | --- | --- |
| `7tv.io` (7TV API) | Fetch the list of emotes for the channel you selected. The request contains that channel's numeric Twitch ID. | When Obsidian starts with a channel selected, when you change the channel in settings, and when your connection returns if the list could not be loaded at startup. |
| `cdn.7tv.app` (7TV image CDN) | Load emote images. | For the previews in the suggestion popup, when a note shows an emote that is not cached yet, and when you pre-cache. |

Nothing about your notes or your vault is sent anywhere. There is no account, no telemetry, and no ads.

Emotes in your notes are links to `cdn.7tv.app`, so any app that displays those notes without the plugin's cache loads the images from 7TV.

## ❓ FAQ / Troubleshooting

**The popup isn't appearing when I type `:`**

Make sure the plugin is enabled in Community plugins and that a streamer or Twitch ID is set in the plugin's settings. The **Status** section there shows how many emotes are loaded.

**Emotes aren't loading or show as broken images**

An emote needs an internet connection the first time it is displayed, so it can be downloaded into the cache. Once cached, it works offline.

**Can I insert emotes while offline?**

Emotes already in your notes keep rendering from the cache. The suggestion popup needs the emote list, which is fetched from 7TV when Obsidian starts, so start Obsidian online if you want to insert new ones.

**I entered a username instead of a numeric ID and nothing works**

The field expects a **numeric** Twitch user ID, not a username. Use any online "Twitch username to user ID" tool to convert it, or pick the streamer from the built-in list.

**Can I use multiple streamers' emote sets at once?**

Currently the plugin loads one streamer's set at a time. Multi-set support may come in a future release.

**Any other issues?**

Let me know so I can fix them. <img src="https://cdn.7tv.app/emote/01HMBMJPV0000D32KQCYBK4S1D/1x.webp" height="20" align="absmiddle" alt="aga" title=":aga:">

## 🤝 Contributing

Bug reports, feature requests, and PRs are welcome. Open an issue on the [GitHub repo](https://github.com/Tinerou/7tv-emotes-obsidian-plugin/issues).

## 📄 License

Released under the MIT License. See [LICENSE](LICENSE) for details. <img src="https://cdn.7tv.app/emote/01FEV00990000FCZBKX8KY8JRF/1x.webp" height="20" align="absmiddle" alt="Nerd" title=":Nerd:">

This plugin is a community project and is not affiliated with 7TV, Twitch, or Obsidian. Emotes belong to their respective creators.
