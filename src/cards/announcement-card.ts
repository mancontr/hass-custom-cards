import { html, css, LitElement, PropertyValues } from "lit"
import { keyed } from "lit/directives/keyed.js"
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

// "text" is the regular box; "recording" while the mic is on; "review" once
// recorded, to listen to it before confirming (nothing is sent by mistake).
type Mode = "text" | "recording" | "review"

interface Recording {
  blob: Blob
  url: string
  // Measured while recording: the duration of a MediaRecorder webm file is
  // often unknown (Infinity) to the audio element.
  duration: number
}

// How long the check (or error) icon stays on the button after sending.
const FEEDBACK_MS = 2000

// Voice messages need the voice_message integration, which stores the
// recording in the local media folder (any user, not only admins can), so it
// can then be played with the regular media_player.play_media.
const VOICE_DOMAIN = "voice_message"
const VOICE_UPLOAD_PATH = "/api/voice_message/upload"
const MAX_RECORDING_S = 30
// Shorter recordings are dropped: most likely a mistaken double tap.
const MIN_RECORDING_S = 1
// Pressing the mic button longer than this records until released, instead
// of until tapping it again.
const HOLD_MS = 400
// Once recorded, the send button takes the place of the stop one: it stays
// locked for a moment, so a double tap on stop can't send it right away.
const SEND_LOCK_MS = 1000
// Plenty for a voice, and keeps a 30s message around 120 KB.
const RECORDING_BITRATE = 32000

function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

function fileExtension(mimeType: string): string {
  if (mimeType.includes("mp4")) return "m4a"
  if (mimeType.includes("ogg")) return "ogg"
  if (mimeType.includes("wav")) return "wav"
  return "webm"
}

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
  mode: Mode
  elapsed: number
  recording?: Recording
  playing: boolean
  playPos: number
  voiceError?: string
  sendLocked: boolean
  private feedbackTimer?: number
  private lockTimer?: number
  private recorder?: MediaRecorder
  private chunks: Blob[] = []
  private recordStart = 0
  private tickTimer?: number
  private audio?: HTMLAudioElement
  // Set while the mic button is held down after starting a recording with it.
  private pressStart?: number
  // The click that follows the pointerdown which started recording, ignored.
  private skipClick = false
  // Waiting for the mic (maybe on the permission prompt).
  private starting = false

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
      mode: { state: true },
      elapsed: { state: true },
      recording: { state: true },
      playing: { state: true },
      playPos: { state: true },
      voiceError: { state: true },
      sendLocked: { state: true },
    }
  }

  constructor() {
    super()
    this.message = ""
    this.focused = false
    this.status = "idle"
    this.mode = "text"
    this.elapsed = 0
    this.playing = false
    this.playPos = 0
    this.sendLocked = false
  }

  setConfig(config: AnnouncementCardConfig) {
    if (!config.entity) throw new Error("You need to define a media player entity")
    this.config = config
  }

  disconnectedCallback() {
    super.disconnectedCallback()
    window.clearTimeout(this.feedbackTimer)
    window.clearTimeout(this.lockTimer)
    this.stopRecording(false)
    this.discardRecording()
  }

  // On entering review, whatever got there (a recording, or a story).
  willUpdate(changed: PropertyValues) {
    if (changed.has("mode") && this.mode === "review") {
      this.sendLocked = true
      window.clearTimeout(this.lockTimer)
      this.lockTimer = window.setTimeout(() => { this.sendLocked = false }, SEND_LOCK_MS)
    }
  }

  L(key: string, params?: { [k: string]: string | number }): string {
    return L(this.hass, key, params)
  }

  // The configured TTS engine, or else the first one available, so it works
  // out of the box on the usual single-engine setups.
  get ttsEntity(): string | undefined {
    return this.config.tts || Object.keys(this.hass.states).find(id => id.startsWith("tts."))
  }

  get voiceAvailable(): boolean {
    return !!this.hass.config?.components?.includes(VOICE_DOMAIN)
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

    const warning = this.voiceError
      || (!this.ttsEntity && this.mode === "text" ? this.L("announce.no-tts") : null)
    const matches = this.focused && this.mode === "text" ? this.getMatches() : []

    return html`
      <ha-card>
        <div class="content">
          <div class="row">
            <div class="input-box ${this.mode}">
              ${this.mode === "recording" ? this.renderRecording()
                : this.mode === "review" ? this.renderReview()
                : this.renderInput()}
            </div>
            ${this.renderButton()}
          </div>
          ${warning ? html`<div class="warning">${warning}</div>` : null}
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

  renderInput() {
    const target = this.hass.states[this.config.entity]
    const targetName = target?.attributes?.friendly_name || this.config.entity
    return html`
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
          class="icon-button"
          icon="mdi:close"
          @mousedown=${(ev: Event) => ev.preventDefault()}
          @click=${this.clear}
        ></ha-icon>
      ` : null}
    `
  }

  renderRecording() {
    return html`
      <span class="rec-dot"></span>
      <span class="time">${formatTime(this.elapsed)}</span>
      <span class="hint">${this.L(this.held ? "announce.release" : "announce.recording")}</span>
      <ha-icon
        class="icon-button"
        icon="mdi:close"
        title=${this.L("announce.cancel")}
        @click=${() => this.stopRecording(false)}
      ></ha-icon>
    `
  }

  get held(): boolean {
    return this.pressStart !== undefined && performance.now() - this.pressStart >= HOLD_MS
  }

  renderReview() {
    const duration = this.recording?.duration || 0
    const progress = duration ? Math.min(1, this.playPos / duration) : 0
    return html`
      <ha-icon
        class="icon-button play"
        icon=${this.playing ? "mdi:pause" : "mdi:play"}
        title=${this.L(this.playing ? "announce.pause" : "announce.play")}
        @click=${this.togglePlay}
      ></ha-icon>
      <div class="progress">
        <div class="progress-fill" style="width: ${progress * 100}%"></div>
      </div>
      <span class="time">${formatTime(this.playing || this.playPos ? this.playPos : duration)}</span>
      <ha-icon
        class="icon-button"
        icon="mdi:delete-outline"
        title=${this.L("announce.discard")}
        ?hidden=${this.status === "sending"}
        @click=${this.discardRecording}
      ></ha-icon>
    `
  }

  // A single button for every mode (not one per mode), so a press that
  // starts recording and its release land on the same element.
  renderButton() {
    const feedbackIcon = { sent: "mdi:check", error: "mdi:alert-circle-outline" }[this.status as string]
    const locked = this.mode === "review" && this.sendLocked

    let icon: string, title: string, disabled = false
    if (this.mode === "recording") {
      icon = "mdi:stop"
      title = this.L("announce.stop")
    } else if (this.showsMic) {
      icon = "mdi:microphone"
      title = this.L("announce.record")
    } else if (locked) {
      icon = "mdi:timer-sand"
      title = this.L("announce.send")
    } else {
      const canSend = this.mode === "review"
        ? !!this.recording && this.status !== "sending"
        : !!this.message.trim() && !!this.ttsEntity && this.status !== "sending"
      icon = feedbackIcon || "mdi:bullhorn"
      title = this.L("announce.send")
      disabled = !canSend && this.status === "idle"
    }

    const stateClass = this.mode === "recording" ? "recording" : locked ? "locked" : this.status
    return html`
      <button
        class="send ${stateClass}"
        title=${title}
        ?disabled=${disabled}
        aria-disabled=${locked ? "true" : "false"}
        style="--lock-ms: ${SEND_LOCK_MS}ms"
        @pointerdown=${this.buttonDown}
        @pointerup=${this.buttonUp}
        @pointercancel=${this.buttonUp}
        @contextmenu=${(ev: Event) => ev.preventDefault()}
        @click=${this.buttonClick}
      >
        <!-- A new element on each icon change, so it animates in. -->
        ${keyed(icon, html`<ha-icon icon=${icon}></ha-icon>`)}
        ${locked ? html`
          <svg class="lock-ring" viewBox="0 0 44 44"><circle cx="22" cy="22" r="20"></circle></svg>
        ` : null}
      </button>
    `
  }

  // An empty box offers to record instead, as in messaging apps.
  get showsMic(): boolean {
    return this.mode === "text" && !this.message.trim() && this.voiceAvailable && this.status === "idle"
  }

  // Recording starts right on press, so holding it down can work too.
  buttonDown(ev: PointerEvent) {
    if (!this.showsMic || ev.button !== 0) return
    // Keeps getting the release even if the finger slides off the button.
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId)
    this.pressStart = performance.now()
    this.skipClick = true
    this.startRecording()
  }

  // Released after holding it: done recording. A quick tap leaves it
  // recording until the stop button is tapped.
  buttonUp() {
    const pressStart = this.pressStart
    this.pressStart = undefined
    // The click comes right after the release, if at all (not after a
    // pointercancel): don't let the flag swallow a later one.
    window.setTimeout(() => { this.skipClick = false })
    if (pressStart !== undefined && this.recorder && performance.now() - pressStart >= HOLD_MS) {
      this.stopRecording(true)
    }
  }

  // Taps (and the keyboard, which has no pointerdown) end up here.
  buttonClick() {
    if (this.skipClick) {
      this.skipClick = false
      return
    }
    if (this.mode === "recording") this.stopRecording(true)
    else if (this.showsMic) this.startRecording()
    else this.send()
  }

  messageChanged(ev: InputEvent) {
    this.message = (ev.target as HTMLInputElement).value
    this.voiceError = undefined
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

  send() {
    if (this.mode === "review") this.sendRecording()
    else if (this.mode === "text") this.sendText()
  }

  // On success the box is emptied (and the list closed, as the keyboard on a
  // phone), on failure the text stays there to retry.
  async sendText() {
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

  async startRecording() {
    if (this.starting || this.recorder) return
    this.voiceError = undefined
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      this.voiceError = this.L("announce.no-mic")
      return
    }
    let stream: MediaStream
    this.starting = true
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      console.warn("Announcement: no access to the microphone:", err)
      this.voiceError = this.L("announce.mic-denied")
      return
    } finally {
      this.starting = false
    }
    // The card may have been removed while the permission prompt was open.
    if (!this.isConnected) {
      stream.getTracks().forEach(t => t.stop())
      return
    }

    const recorder = new MediaRecorder(stream, { audioBitsPerSecond: RECORDING_BITRATE })
    this.chunks = []
    recorder.ondataavailable = ev => { if (ev.data.size) this.chunks.push(ev.data) }
    recorder.start()
    this.recorder = recorder
    this.recordStart = performance.now()
    this.elapsed = 0
    this.mode = "recording"
    this.tickTimer = window.setInterval(() => {
      this.elapsed = (performance.now() - this.recordStart) / 1000
      if (this.elapsed >= MAX_RECORDING_S) this.stopRecording(true)
    }, 200)
  }

  // Stops the mic, and either keeps the recording to review it, or drops it.
  stopRecording(keep: boolean) {
    const recorder = this.recorder
    if (!recorder) return
    this.recorder = undefined
    window.clearInterval(this.tickTimer)
    const duration = Math.min(MAX_RECORDING_S, (performance.now() - this.recordStart) / 1000)
    if (duration < MIN_RECORDING_S) keep = false
    const chunks = this.chunks

    recorder.onstop = () => {
      recorder.stream.getTracks().forEach(t => t.stop())
      if (!keep || !this.isConnected) return
      const blob = new Blob(chunks, { type: recorder.mimeType })
      this.recording = { blob, url: URL.createObjectURL(blob), duration }
      this.playPos = 0
      this.mode = "review"
    }
    recorder.stop()
    if (!keep) this.mode = "text"
  }

  togglePlay() {
    const recording = this.recording
    if (!recording) return
    if (!this.audio) {
      const audio = new Audio(recording.url)
      audio.ontimeupdate = () => { this.playPos = audio.currentTime }
      audio.onplay = () => { this.playing = true }
      audio.onpause = () => { this.playing = false }
      audio.onended = () => {
        this.playing = false
        this.playPos = 0
      }
      this.audio = audio
    }
    if (this.playing) this.audio.pause()
    else this.audio.play().catch(err => console.warn("Announcement: could not play the recording:", err))
  }

  discardRecording() {
    if (this.audio) {
      this.audio.pause()
      this.audio = undefined
    }
    if (this.recording) URL.revokeObjectURL(this.recording.url)
    this.recording = undefined
    this.playing = false
    this.playPos = 0
    if (this.mode === "review") this.mode = "text"
  }

  // Uploads the recording (see VOICE_UPLOAD_PATH) and plays it as an
  // announcement. On failure it stays there to retry.
  async sendRecording() {
    const recording = this.recording
    if (!recording || this.sendLocked || this.status === "sending") return
    this.audio?.pause()
    this.setStatus("sending")
    try {
      const form = new FormData()
      form.append("file", recording.blob, `voice-message.${fileExtension(recording.blob.type)}`)
      const response = await this.hass.fetchWithAuth(VOICE_UPLOAD_PATH, { method: "POST", body: form })
      if (!response.ok) throw new Error(`Upload failed with status ${response.status}`)
      const { media_content_id } = await response.json()
      await this.hass.callService("media_player", "play_media", {
        entity_id: this.config.entity,
        media_content_id,
        media_content_type: "music",
        announce: true,
      })
      this.discardRecording()
      this.setStatus("sent")
    } catch (err) {
      console.warn("Announcement: could not send the voice message:", err)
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
        min-height: 42px;
        box-sizing: border-box;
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
      .input-box.recording, .input-box.review {
        gap: 8px;
      }
      .icon-button {
        cursor: pointer;
      }
      .icon-button[hidden] {
        visibility: hidden;
      }
      .input-box .play {
        color: var(--primary-color);
        margin-left: 4px;
        --mdc-icon-size: 24px;
      }
      .rec-dot {
        flex: 0 0 auto;
        width: 10px;
        height: 10px;
        margin-left: 8px;
        border-radius: 50%;
        background-color: var(--error-color, #db4437);
        animation: blink 1s ease-in-out infinite alternate;
      }
      @keyframes blink {
        to { opacity: 0.3; }
      }
      .time {
        flex: 0 0 auto;
        color: var(--primary-text-color);
        font-variant-numeric: tabular-nums;
      }
      .hint {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .progress {
        flex: 1 1 auto;
        height: 4px;
        border-radius: 2px;
        background-color: var(--divider-color);
        overflow: hidden;
      }
      .progress-fill {
        height: 100%;
        background-color: var(--primary-color);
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
        position: relative;
        transition: background-color 0.3s ease, opacity 0.2s;
        --mdc-icon-size: 22px;
        /* Holding it down to record shouldn't scroll, select or open menus. */
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
        -webkit-touch-callout: none;
      }
      .send:disabled {
        opacity: 0.4;
        cursor: default;
      }
      .send.sending {
        opacity: 0.6;
        cursor: default;
      }
      .send ha-icon {
        animation: icon-in 0.2s ease-out;
      }
      @keyframes icon-in {
        from { transform: scale(0.5); opacity: 0; }
      }
      .send.locked {
        background-color: var(--secondary-text-color);
        cursor: default;
      }
      .send.locked ha-icon {
        animation: icon-in 0.2s ease-out, hourglass 0.6s ease-in-out 0.2s forwards;
      }
      @keyframes hourglass {
        from { transform: rotate(0deg); }
        to { transform: rotate(180deg); }
      }
      /* Fills up around the button while it's locked. */
      .lock-ring {
        position: absolute;
        inset: -3px;
        width: calc(100% + 6px);
        height: calc(100% + 6px);
        transform: rotate(-90deg);
        pointer-events: none;
      }
      .lock-ring circle {
        fill: none;
        stroke: var(--primary-color);
        stroke-width: 2.5;
        stroke-linecap: round;
        stroke-dasharray: 126;
        stroke-dashoffset: 126;
        animation: lock-ring var(--lock-ms) linear forwards;
      }
      @keyframes lock-ring {
        to { stroke-dashoffset: 0; }
      }
      .send.sent {
        background-color: var(--success-color, #43a047);
      }
      .send.error, .send.recording {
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
registerCard("announcement-card", "Announcement Card", "Type a short message, or record a voice message, and announce it out loud on a speaker or speaker group.")
