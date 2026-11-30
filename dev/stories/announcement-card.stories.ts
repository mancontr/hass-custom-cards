import type { Meta, StoryObj } from "@storybook/web-components-vite"
import { renderCardEl } from "../story-helpers"

interface Args {
  speakerName: string
  placeholder: string
  options: string
  withTts: boolean
  failing: boolean
  language: "en" | "es"
  message: string
}

const SPEAKER = "media_player.whole_house"
const TTS = "tts.google_translate_en_com"

const meta: Meta<Args> = {
  title: "Cards/Announcement",
  argTypes: {
    speakerName: { control: "text", description: "Friendly name of the target media player" },
    placeholder: { control: "text", description: "Custom placeholder (empty for the default one, with the speaker's name)" },
    options: { control: "text", description: "Comma separated suggested messages" },
    withTts: { control: "boolean", description: "Whether there's a TTS engine available" },
    failing: { control: "boolean", description: "Make the tts.speak call fail, to see the error state" },
    language: { control: { type: "radio" }, options: ["en", "es"] },
    message: { control: "text", description: "Initial text in the box" },
  },
  args: {
    speakerName: "Whole House",
    placeholder: "",
    options: "Dinner is ready!, Dogs inside?, Leaving in 5 minutes, Time for bed",
    withTts: true,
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
    const extraHass = {
      language: args.language,
      selectedLanguage: args.language,
      // Takes a moment, like the real call, so the sending state shows up.
      callService: (domain: string, service: string, data: unknown) => {
        // eslint-disable-next-line no-console
        console.log("[dev] callService", domain, service, data)
        return new Promise((resolve, reject) => setTimeout(
          () => args.failing ? reject(new Error("Mocked failure")) : resolve(undefined),
          400,
        ))
      },
    }
    const wrapper = renderCardEl("announcement-card", states, config, undefined, extraHass)
    const card = wrapper.querySelector("announcement-card") as HTMLElement & { message: string }
    card.message = args.message
    return wrapper
  },
}

export default meta
type Story = StoryObj<Args>

// Click the box to see the suggestions; sending logs the tts.speak call to
// the console.
export const Basic: Story = {}

export const WithMessage: Story = { args: { message: "Dogs inside?" } }

export const Spanish: Story = {
  args: {
    language: "es",
    speakerName: "Toda la casa",
    options: "¡A cenar!, ¿Perros dentro?, Salimos en 5 minutos, Hora de dormir",
  },
}

export const Failing: Story = { args: { failing: true, message: "Dogs inside?" } }

// No TTS engine set up in HA: the card says so, and the button stays disabled.
export const NoTts: Story = { args: { withTts: false } }

export const CustomPlaceholder: Story = { args: { placeholder: "Say something to the whole house…" } }

export const NoOptions: Story = { args: { options: "" } }
