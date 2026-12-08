# Announcement Card

A custom card to type a short message (like "Dogs inside?") and have it spoken out loud on a speaker or speaker group, using Home Assistant's [Text-to-speech](https://www.home-assistant.io/integrations/tts/) integration.
It can also record a voice message and play it on the speakers, like a voice note in a messaging app.

![Screenshot of the custom card](./announcement-card.png)

## Configuration

You need a media player to play the message on (a single speaker, or a group of them), and a text-to-speech engine,
such as [Google Translate](https://www.home-assistant.io/integrations/google_translate/) or [Piper](https://www.home-assistant.io/integrations/piper/).

Add it to your dashboard from the card picker and set it up with the visual editor, or use a YAML card of type `custom:announcement-card`.

Example configuration:

```yml
type: custom:announcement-card
entity: media_player.whole_house
options:
  - Dinner is ready!
  - Dogs inside?
  - Leaving in 5 minutes
```

A comprehensive list of available options is provided below:

| Field          | Required | Description |
|----------------|----------|-------------|
| entity         | Yes      | The media player to play the message on (a speaker or a group). |
| tts            | No       | The text-to-speech engine to use. Defaults to the first one available. |
| placeholder    | No       | Text shown in the empty box. Defaults to "Message for" followed by the speaker's name. |
| options        | No       | A list of suggested messages, shown below the box when focusing it. |

## Usage

Type the message and press the megaphone button (or Enter) to announce it. The box is emptied once the message is sent,
and the button briefly turns into a check mark. If sending fails, the button shows an error and the text is kept to try again.

When focusing the box, the suggested messages from the configuration show up right below it. Clicking one fills the box with it,
so it can still be edited before sending. Typing narrows down the list to the suggestions containing the text,
ignoring case and accents. Escape closes the list.

Typed messages aren't stored anywhere, and the card needs no helper entities.

## Voice messages

![Screenshot of a recorded voice message, ready to be listened to and sent](./announcement-card-voice.png)

With the box empty, the button shows a microphone instead. Tap it to start recording: the box shows the elapsed time,
and the button turns into a red stop button to tap when done. Or hold it down instead, and recording stops as soon as you let go.
Recording stops by itself after 30 seconds, and the cross in the box cancels it. Recordings shorter than a second are dropped.

Once recorded, nothing is sent yet: the box lets you listen to the message first (play button and progress bar),
or throw it away (trash can). Press the megaphone button to confirm and announce it. That button stays grey for a second
after recording, with an hourglass, so a double tap on the stop button can't send it by mistake. As with typed messages,
the button shows a check mark when it's sent, and an error if it fails, keeping the recording to try again.

Voice messages need:

- The [Voice Message](https://github.com/mancontr/voice_message) integration, which receives the recording and stores it
  in Home Assistant's local media folder, so it can be played on the speakers. Any user can send them, not only admins.
  The microphone button only shows up once the integration is loaded: installing it isn't enough, it also needs
  `voice_message:` in your `configuration.yaml` (and a restart).
- A secure (https) connection to Home Assistant, as browsers only allow the microphone there. The companion app works too.
