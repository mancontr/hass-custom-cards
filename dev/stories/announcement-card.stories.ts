import type { Meta, StoryObj } from "@storybook/web-components-vite"
import { renderCardEl } from "../story-helpers"

interface Args {
  speakerName: string
  placeholder: string
  options: string
  withTts: boolean
  withVoice: boolean
  recorded: boolean
  failing: boolean
  language: "en" | "es"
  message: string
}

const SPEAKER = "media_player.whole_house"
const TTS = "tts.google_translate_en_com"

// A few seconds of a soft two-tone chime as a WAV file, standing in for a
// voice recording so the review step can be seen (and played) without a mic.
function fakeRecording(seconds: number): Blob {
  const rate = 16000
  const samples = rate * seconds
  const view = new DataView(new ArrayBuffer(44 + samples * 2))
  const text = (offset: number, value: string) =>
    [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)))
  text(0, "RIFF"); view.setUint32(4, 36 + samples * 2, true); text(8, "WAVE")
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  text(36, "data"); view.setUint32(40, samples * 2, true)
  for (let i = 0; i < samples; i++) {
    const t = i / rate
    const freq = t % 1 < 0.5 ? 523 : 659
    const envelope = Math.sin(Math.PI * ((t % 0.5) / 0.5))
    view.setInt16(44 + i * 2, Math.sin(2 * Math.PI * freq * t) * envelope * 6000, true)
  }
  return new Blob([view], { type: "audio/wav" })
}

const meta: Meta<Args> = {
  title: "Cards/Announcement",
  argTypes: {
    speakerName: { control: "text", description: "Friendly name of the target media player" },
    placeholder: { control: "text", description: "Custom placeholder (empty for the default one, with the speaker's name)" },
    options: { control: "text", description: "Comma separated suggested messages" },
    withTts: { control: "boolean", description: "Whether there's a TTS engine available" },
    withVoice: { control: "boolean", description: "Whether the voice_message integration is loaded (shows the mic button)" },
    recorded: { control: "boolean", description: "Start with a recorded message to review (a chime instead of a voice)" },
    failing: { control: "boolean", description: "Make sending fail, to see the error state" },
    language: { control: { type: "radio" }, options: ["en", "es"] },
    message: { control: "text", description: "Initial text in the box" },
  },
  args: {
    speakerName: "Whole House",
    placeholder: "",
    options: "Dinner is ready!, Dogs inside?, Leaving in 5 minutes, Time for bed",
    withTts: true,
    withVoice: true,
    recorded: false,
    failing: false,
    language: "en",
    message: "",
  },
  render: args => {
    const states = {
      [SPEAKER]: { state: "idle", attributes: { friendly_name: args.speakerName } },
      ...(args.withTts ? { [TTS]: { state: "unknown", attributes: { friendly_name: "Google Translate" } } } : {}),
    }
    const config = {
      entity: SPEAKER,
      placeholder: args.placeholder || undefined,
      options: args.options.split(",").map(s => s.trim()).filter(Boolean),
    }
    // Both take a moment, like the real calls, so the sending state shows up.
    const later = <T>(value: T) => new Promise<T>((resolve, reject) => setTimeout(
      () => args.failing ? reject(new Error("Mocked failure")) : resolve(value),
      400,
    ))
    const extraHass = {
      language: args.language,
      selectedLanguage: args.language,
      config: { components: args.withVoice ? ["voice_message"] : [] },
      callService: (domain: string, service: string, data: unknown) => {
        // eslint-disable-next-line no-console
        console.log("[dev] callService", domain, service, data)
        return later(undefined)
      },
      // Stands in for the voice_message integration's upload endpoint.
      fetchWithAuth: (path: string, init: { body: FormData }) => {
        const file = init.body.get("file") as File
        // eslint-disable-next-line no-console
        console.log("[dev] fetchWithAuth", path, file.name, file.type, file.size)
        return later(new Response(JSON.stringify({
          media_content_id: `media-source://media_source/local/voice_messages/${file.name}`,
        })))
      },
    }
    const wrapper = renderCardEl("announcement-card", states, config, undefined, extraHass)
    const card = wrapper.querySelector("announcement-card") as HTMLElement & {
      message: string
      mode: string
      recording?: { blob: Blob, url: string, duration: number }
    }
    card.message = args.message
    if (args.recorded) {
      const blob = fakeRecording(4)
      card.recording = { blob, url: URL.createObjectURL(blob), duration: 4 }
      card.mode = "review"
    }
    return wrapper
  },
}

export default meta
type Story = StoryObj<Args>

// Click the box to see the suggestions; sending logs the tts.speak call to
// the console. With the box empty, the button records a voice message (uses
// the real mic); sending it logs the upload and play_media calls.
export const Basic: Story = {}

// A recorded message waiting to be listened to and confirmed.
export const Recorded: Story = { args: { recorded: true } }

// Without the voice_message integration there's no mic: the card works as
// before, text only.
export const NoVoice: Story = { args: { withVoice: false } }

export const WithMessage: Story = { args: { message: "Dogs inside?" } }

export const Spanish: Story = {
  args: {
    language: "es",
    speakerName: "Toda la casa",
    options: "¡A cenar!, ¿Perros dentro?, Salimos en 5 minutos, Hora de dormir",
  },
}

export const Failing: Story = { args: { failing: true, message: "Dogs inside?" } }

export const FailingVoice: Story = { args: { failing: true, recorded: true } }

// No TTS engine set up in HA: the card says so, and typed messages can't be
// sent (voice messages still can).
export const NoTts: Story = { args: { withTts: false } }

export const CustomPlaceholder: Story = { args: { placeholder: "Say something to the whole house…" } }

export const NoOptions: Story = { args: { options: "" } }
