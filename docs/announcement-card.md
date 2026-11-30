# Announcement Card

A custom card to type a short message (like "Dogs inside?") and have it spoken out loud on a speaker or speaker group, using Home Assistant's [Text-to-speech](https://www.home-assistant.io/integrations/tts/) integration.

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

Messages aren't stored anywhere, and the card needs no helper entities.
