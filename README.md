<h1 align="center">Smart Composer</h1>

<p align="center">
  <a href="https://github.com/glowingjade/obsidian-smart-composer/wiki">Documentation</a>
</p>

> [!NOTE]
> **What's New**
>
> **📄 Document OCR** — Convert PDFs to Markdown with Mistral OCR from the file menu or command palette
> 
> **🔑 Keychain Storage** — API keys and subscription tokens are stored in Obsidian Keychain
> 
> **🔍 Embeddings** — Voyage AI embedding models, and faster vault search with embeddings stored in sharded files
> 
> **💻 CLI Tools** — Run CLI tools from chat with per-run approval, with Obsidian and Google Workspace presets
> 
> **v1.2.7** — Connect your OpenAI account directly (no API key required)
> 
> **v1.2.6** — Support for GPT-5.2, Opus 4.5, Gemini 3, and Grok 4.1
> 
> **🔌 MCP Support** — Connect Smart Composer to external tools and data sources via the [Model Context Protocol](https://modelcontextprotocol.io)

![SC1_Title.gif](https://github.com/user-attachments/assets/a50a1f80-39ff-4eba-8090-e3d75e7be98c)

Everytime we ask ChatGPT, we need to put so much context information for each query. Why spend time putting background infos that are already in your vault?

**Smart Composer is an Obsidian plugin that helps you write efficiently with AI by easily referencing your vault content.** Inspired by Cursor AI and ChatGPT Canvas, this plugin unifies your note-taking and content creation process within Obsidian.

## Credential storage

On Obsidian 1.11.5+, API keys and subscription credentials are stored in Obsidian
Keychain as `smart-composer-<provider id>`; only that reference stays in
`data.json`. When Keychain is unavailable, they are kept in `data.json`. Keychain
values do not sync with `data.json`, so other devices need the API key or
subscription sign-in again.

## Features

### Contextual Chat

![SC2_ContextChat.gif](https://github.com/user-attachments/assets/8da4c189-399a-450a-9591-95f1c9af1bc8)

Upgrade your note-taking experience with our Contextual AI Assistant, inspired by Cursor AI. Unlike typical AI plugins, our assistant allows you to **precisely select the context for your conversation.**

- Type `@<fname>` to choose specific files/folders as your conversation context
- Get responses based on selected vault content

#### Multimedia Context

<img src="https://github.com/user-attachments/assets/b22175d4-80a2-4122-8555-2b9dd4987f93" alt="SC2-2_MultiContext.png" width="360"/>

Now, you can **add website links and images** as additional context for your queries.

- Website content is automatically extracted
- **Image support**: Add images directly to your chat through:
  - Upload button
  - Drag & drop
  - Paste from clipboard
- **Youtube link support**: YouTube transcripts are fetched and included as context

### Apply Edit

![SC3_ApplyEdit.gif](https://github.com/user-attachments/assets/35ee03ff-4a61-4d08-8032-ca61fb37dcf1)

Smart Composer **suggests edits to your document.** You can apply with a single click.

- Offers document change recommendations
- Apply suggested changes instantly

### Vault Search (RAG)

![SC4_RAG-ezgif.com-crop-video.gif](https://github.com/user-attachments/assets/91c3ab8d-56d7-43b8-bb4a-1e73615a40ec)

**Automatically find and use relevant notes** from your vault to enhance AI responses.

- Hit `Cmd+Shift+Enter` to run Vault Search answer
- Semantic search across your vault to find the most relevant context

### Model Context Protocol (MCP)

![mcp_demo](https://github.com/user-attachments/assets/4c80a1af-4cbf-4aa4-90d2-457499553357)

Connect Smart Composer to external MCP servers.
MCP lets you use powerful third-party tools and data sources right inside your chat.

### Google Workspace CLI (Windows desktop)

Under **Smart Composer → CLI Connections**, open **Edit** on the **Google Workspace** preset (included and disabled by default; if removed, restore it with **Add Google Workspace Preset**) to follow the PowerShell install command (`install.ps1`) or Google's [official Workspace CLI guide](https://developers.google.com/workspace/guides/workspace-cli) (`gwscli.exe`, distinct from `gws`).

Create a Desktop app (`installed`) OAuth client in Google Cloud with **"Use this client for an AI-powered agent"** enabled, then import or paste its client JSON in **Edit** (stored strictly in Obsidian Keychain; delete the downloaded file afterward). Optionally select write-service scopes in **Edit** (read-only scopes across Workspace services are always included). An explicit absolute executable path takes precedence; otherwise Smart Composer looks up `gwscli.exe` on `PATH` and falls back to `%USERPROFILE%\bin\gwscli.exe`. If you installed it elsewhere, restart Obsidian after updating `PATH` or set the absolute path in **Edit**.

Click **Connect & Test** (`▶`) to verify `gwscli.exe`, sign in through your browser for the current session, and run a live smoke test using `GWSCLI_OAUTH_TOKEN`. Tokens stay in memory only and are cleared when you click **Disconnect** or close Obsidian (without revoking your Google Cloud project grant on other devices). If you previously signed in via terminal, run `gwscli auth reset` once to remove old files in `%APPDATA%\gwscli`. Enable the preset to make it available to chat.

Pure read-only queries and help/schema lookups run automatically (excluding local file downloads such as `drive download_file_content`); write, download, and unrecognized commands require your approval before running. The working directory is your vault and CLI results go back to chat. Keep credentials out of chat. If Google requires interactive confirmation, review the action separately in a terminal. The preset cannot answer prompts.

### Document OCR

Convert PDFs to Markdown with [Mistral OCR](https://mistral.ai/news/mistral-ocr) from the file menu or the command palette.

- The note is created next to the PDF, with images in an `assets` folder
- The original PDF is moved into the `assets` folder

### Additional Features

- **Custom Model Selection**: Use your own model by setting your API Key (stored locally). Supported API providers:
  - OpenAI
  - Anthropic
  - Google (Gemini)
  - xAI
  - DeepSeek
  - Mistral
  - Voyage AI (embeddings)
  - Perplexity
  - OpenRouter
  - Azure OpenAI
  - Ollama
  - LM Studio
  - Any other OpenAI-compatible providers
- **Local Model Support**: Run open-source LLMs and embedding models locally with [Ollama](https://ollama.ai) for complete privacy and offline usage.
- **Custom System Prompts**: Define your own system prompts that will be applied to every chat conversation.
- **Prompt Templates**: Create and reuse templates for common queries by typing `/` in the chat view. Perfect for standardizing repetitive tasks.
  - Create templates from any selected text with one click

## Getting Started

> [!IMPORTANT]
> **Installer Version Requirement**  
> Smart Composer requires a recent version of the Obsidian installer. If you experience issues with the plugin not loading properly:
> 
> 1. First, try updating Obsidian normally at `Settings > General > Check for updates`.
> 
> 2. If issues persist, manually update your Obsidian installer:
>    - Download the latest installer from [Obsidian's download page](https://obsidian.md/download)
>    - Close Obsidian completely
>    - Run the new installer

1. Open Obsidian Settings
2. Navigate to "Community plugins" and click "Browse"
3. Search for "Smart Composer" and click Install
4. Enable the plugin in Community plugins
5. Set up Smart Composer in plugin settings:
   - **Connect subscription (no API key)**: Connect your OpenAI account in `Settings > Smart Composer > Providers > openai`
   - **API Providers (usage-based billing)**: Add an API key in `Settings > Smart Composer > Providers`
     - OpenAI: [ChatGPT API Keys](https://platform.openai.com/api-keys)
     - Anthropic: [Claude API Keys](https://console.anthropic.com/settings/keys)
     - Gemini: [Gemini API Keys](https://aistudio.google.com/apikey)

> [!TIP]
> **Looking for a free option?**  
> Gemini API provides the best performance among free models for Smart Composer. Recommended for users looking for a free option.
> _When using free APIs, please review the provider’s privacy policy before sending sensitive data._

**📚 For detailed setup instructions and documentation, please visit our [Documentation](https://github.com/glowingjade/obsidian-smart-composer/wiki).**

## Contributing

We welcome all kinds of contributions to Smart Composer, including bug reports, bug fixes, documentation improvements, and feature enhancements.

If you're interested in contributing, please refer to our [CONTRIBUTING.md](CONTRIBUTING.md) file for detailed information on:

- Setting up the development environment
- Our development workflow
- Working with the database schema
- The process for submitting pull requests
- Known issues and solutions for developers


## Contributors

### Core Team

These contributors were instrumental in shaping the initial vision, architecture, and design of Smart Composer:

**[@glowingjade](https://github.com/glowingjade)** ([Twitter](https://x.com/andy_suh_)), **[@kevin-on](https://github.com/kevin-on)**, **[@realsnoopso](https://github.com/realsnoopso)** ([Twitter](https://twitter.com/RealSnoopSo) · [LinkedIn](https://linkedin.com/in/realsnoopso)), **[@woosukji](https://github.com/woosukji)**

### Additional Contributors

We also want to thank everyone else who has contributed. Your time and effort help make Smart Composer better for everyone!

## License

This project is licensed under the [MIT License](LICENSE).
