import { html, css, LitElement } from "lit"
import L from "../intl"
import { ExtendedHomeAssistant } from "../types"
import { findEntities, formTexts, registerCard } from "../editor"

interface AnnouncementCardConfig {
  entity: string
  tts?: string
  placeholder?: string
  options?: string[]
}

type SendStatus = "idle" | "sending" | "sent" | "error"

// How long the check (or error) icon stays on the button after sending.
const FEEDBACK_MS = 2000

// Case and accent insensitive, so "perros" finds "¿Perros dentro?".
function normalize(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim()
}

class AnnouncementCard extends LitElement {
  config!: AnnouncementCardConfig
  hass!: ExtendedHomeAssistant
  message: string
  focused: boolean
  status: SendStatus
  private feedbackTimer?: number

  static getConfigForm() {
    return {
      schema: [
        { name: "entity", required: true, selector: { entity: { filter: { domain: "media_player" } } } },
        { name: "tts", selector: { entity: { filter: { domain: "tts" } } } },
        { name: "placeholder", selector: { text: {} } },
        { name: "options", selector: { text: { multiple: true } } },
      ],
      ...formTexts("announce.editor"),
    }
  }

  static getStubConfig(hass: ExtendedHomeAssistant, unused?: string[]) {
    return {
      entity: findEntities(hass, unused, "media_player")[0] || "media_player.living_room",
    }
  }

  static get properties() {
    return {
      hass: {},
      config: {},
      message: { state: true },
      focused: { state: true },
      status: { state: true },
    }
  }

  constructor() {
    super()
    this.message = ""
    this.focused = false
    this.status = "idle"
  }

  setConfig(config: AnnouncementCardConfig) {
    if (!config.entity) throw new Error("You need to define a media player entity")
    this.config = config
  }

  disconnectedCallback() {
    super.disconnectedCallback()
    window.clearTimeout(this.feedbackTimer)
  }

  L(key: string, params?: { [k: string]: string | number }): string {
    return L(this.hass, key, params)
  }

  // The configured TTS engine, or else the first one available, so it works
  // out of the box on the usual single-engine setups.
  get ttsEntity(): string | undefined {
    return this.config.tts || Object.keys(this.hass.states).find(id => id.startsWith("tts."))
  }

  get options(): string[] {
    return (this.config.options || []).map(o => String(o).trim()).filter(Boolean)
  }

  // Options containing the typed text (all of them while the box is empty),
  // the ones starting with it first. An option already typed in full is left
  // out: picking it would change nothing.
  getMatches(): string[] {
    const q = normalize(this.message)
    const starts: string[] = []
    const contains: string[] = []
    for (const option of this.options) {
      const text = normalize(option)
      if (text === q) continue
      if (text.startsWith(q)) starts.push(option)
      else if (text.includes(q)) contains.push(option)
    }
    return [...starts, ...contains]
  }

  render() {
    if (!this.hass || !this.config) return html``

    const target = this.hass.states[this.config.entity]
    const targetName = target?.attributes?.friendly_name || this.config.entity
    const matches = this.focused ? this.getMatches() : []
    const canSend = !!this.message.trim() && !!this.ttsEntity && this.status !== "sending"

    const buttonIcon = {
      idle: "mdi:bullhorn",
      sending: "mdi:bullhorn",
      sent: "mdi:check",
      error: "mdi:alert-circle-outline",
    }[this.status]

    return html`
      <ha-card>
        <div class="content">
          <div class="row">
            <div class="input-box">
              <input
                type="text"
                enterkeyhint="send"
                autocomplete="off"
                .value=${this.message}
                placeholder=${this.config.placeholder || this.L("announce.placeholder", { name: targetName })}
                @input=${this.messageChanged}
                @keydown=${this.keyDown}
                @focus=${() => { this.focused = true }}
                @blur=${() => { this.focused = false }}
              />
              ${this.message ? html`
                <ha-icon
                  class="clear"
                  icon="mdi:close"
                  @mousedown=${(ev: Event) => ev.preventDefault()}
                  @click=${this.clear}
                ></ha-icon>
              ` : null}
            </div>
            <button
              class="send ${this.status}"
              title=${this.L("announce.send")}
              ?disabled=${!canSend && this.status === "idle"}
              @click=${this.send}
            >
              <ha-icon icon=${buttonIcon}></ha-icon>
            </button>
          </div>
          ${!this.ttsEntity ? html`
            <div class="warning">${this.L("announce.no-tts")}</div>
          ` : null}
          ${matches.length ? html`
            <!-- mousedown keeps the focus in the input, so the list doesn't
                 close (on blur) before the click lands. -->
            <div class="suggestions" @mousedown=${(ev: Event) => ev.preventDefault()}>
              ${matches.map(option => html`
                <div class="suggestion" @click=${() => this.pick(option)}>
                  <ha-icon icon="mdi:message-text-outline"></ha-icon>
                  <span>${option}</span>
                </div>
              `)}
            </div>
          ` : null}
        </div>
      </ha-card>
    `
  }

  messageChanged(ev: InputEvent) {
    this.message = (ev.target as HTMLInputElement).value
    if (this.status === "error") this.setStatus("idle")
  }

  keyDown(ev: KeyboardEvent) {
    if (ev.key === "Enter") this.send()
    else if (ev.key === "Escape") (ev.target as HTMLInputElement).blur()
  }

  pick(option: string) {
    this.message = option
    this.input?.focus()
  }

  clear() {
    this.message = ""
    this.input?.focus()
  }

  get input() {
    return this.shadowRoot?.querySelector("input")
  }

  setStatus(status: SendStatus) {
    window.clearTimeout(this.feedbackTimer)
    this.status = status
    if (status === "sent" || status === "error") {
      this.feedbackTimer = window.setTimeout(() => { this.status = "idle" }, FEEDBACK_MS)
    }
  }

  // On success the box is emptied (and the list closed, as the keyboard on a
  // phone), on failure the text stays there to retry.
  async send() {
    const message = this.message.trim()
    const tts = this.ttsEntity
    if (!message || !tts || this.status === "sending") return
    this.setStatus("sending")
    try {
      await this.hass.callService("tts", "speak", {
        entity_id: tts,
        media_player_entity_id: this.config.entity,
        message,
      })
      this.message = ""
      this.input?.blur()
      this.setStatus("sent")
    } catch (err) {
      console.warn("Announcement: could not send the message:", err)
      this.setStatus("error")
    }
  }

  static get styles() {
    return css`
      ha-card {
        color: var(--primary-text-color,inherit);
      }
      /* On an inner div rather than ha-card itself, like the other cards. */
      .content {
        padding: 16px;
      }
      .row {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .input-box {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        align-items: center;
        background-color: var(--secondary-background-color);
        border-radius: 8px;
        padding: 0 8px 0 4px;
        color: var(--secondary-text-color);
        --mdc-icon-size: 20px;
      }
      .input-box input {
        flex: 1 1 auto;
        min-width: 0;
        background: none;
        border: none;
        outline: none;
        color: var(--primary-text-color);
        font: inherit;
        font-size: 16px; /* Avoids iOS zooming in on focus */
        padding: 10px 8px;
      }
      .input-box input::placeholder {
        color: var(--secondary-text-color);
      }
      .input-box .clear {
        cursor: pointer;
      }
      .send {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 42px;
        height: 42px;
        border: none;
        border-radius: 50%;
        background-color: var(--primary-color);
        color: var(--text-primary-color, #fff);
        cursor: pointer;
        padding: 0;
        transition: background-color 0.2s, opacity 0.2s;
        --mdc-icon-size: 22px;
      }
      .send:disabled {
        opacity: 0.4;
        cursor: default;
      }
      .send.sending {
        opacity: 0.6;
        cursor: default;
      }
      .send.sent {
        background-color: var(--success-color, #43a047);
      }
      .send.error {
        background-color: var(--error-color, #db4437);
      }
      .warning {
        color: var(--error-color, #db4437);
        font-size: 12px;
        padding: 8px 4px 0;
      }
      .suggestions {
        border: 1px solid var(--divider-color);
        border-radius: 8px;
        margin-top: 8px;
        overflow: hidden;
      }
      .suggestion {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 8px 12px;
        cursor: pointer;
        --mdc-icon-size: 20px;
      }
      .suggestion ha-icon {
        color: var(--secondary-text-color);
      }
      .suggestion + .suggestion {
        border-top: 1px solid var(--divider-color);
      }
      .suggestion:hover {
        background-color: var(--secondary-background-color);
      }
    `
  }

}

customElements.define("announcement-card", AnnouncementCard)
registerCard("announcement-card", "Announcement Card", "Type a short message and announce it out loud on a speaker or speaker group.")
