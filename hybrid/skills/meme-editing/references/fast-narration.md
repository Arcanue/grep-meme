# A quick voice-over covered in pictures

News, explainers and tech stories where a voice runs without a pause and nobody is on camera. Set `style: "narrated"` in `read_video`; it makes memes silent, short and frequent, and never stops the voice for them. This page is about the rest of the screen, because in these videos memes are the smaller part of it.

If a video skill (HyperFrames, Remotion) is building the film, it decides how shots look and move. This is what to put in them.

## The voice comes first

Write the script, record or generate it, and cut the pauses out before you make a single picture. Then run `read_video` on the audio: its word times are the timeline for everything else.

Keep one idea per sentence and put the surprise at its end, where a picture can land on it. Spend the most work on the first minute. That is where people decide to stay.

## Something changes every two or three seconds

Go through the lines and give every idea its own picture. A change doesn't have to be a new shot: moving in on a screenshot, marking the words being read, adding the next bar of a chart or dropping a meme on top all count.

| The voice | Show |
|---|---|
| reports something | the real headline, post, commit or release note, cropped to the sentence that matters, with the words marked as they are said |
| explains how it works | a few lines of code with one line lit, or a diagram that grows piece by piece |
| gives a number | the number alone and large, or a chart that draws itself |
| names a product, company or person | its logo, its page, its screen |
| tells the history | the old screen or page, with the year |
| gives an opinion, or makes a joke | a meme |

Use real evidence and take it from the source. Never make up a headline, a post, a quote or a benchmark. If a fake one is the joke, make it impossible to mistake for a real one.

## Memes in the gaps

- **Land on the word.** Anchor with `on_line` and `on_word`, on the word that carries the joke. An overlay then stays with the shot it lands on: if the next shot is a moment away it waits for it, and it leaves at the cut. So check which shot is up at that word, and that it's the one your joke is about; pictures often run a little behind the voice.
- **On top of the evidence is the default.** A cut-out face next to a headline comments on it while the headline stays readable. Look at the shot underneath and choose the empty side.
- **Full screen for the best ones,** when there is nothing on screen that people still need to read.
- **Label them.** A `label` turns a picture everybody knows into a joke about this story: "THE INTERN" on a smug face, "OUR TEST SUITE" on a sleeping guard. Name who or what it stands for; don't explain the joke.
- **Not every line.** Leave a shot alone while people have to read or follow it. A meme that only repeats the word just spoken is filler.
- **One clip may speak.** When the sound of a clip is the joke, use `mode: "insert"` with `mute: false`. The voice stops for it, so do it once. A clip that opens or closes the video (`place`) keeps its sound without that, unless you set `mute: true`.
- **Sounds are welcome,** short and low: a click on a cut, a thud under a number. Not under every meme.

## Before you call it done

- Look at one frame every two seconds. Does anything sit unchanged for more than four? Can each text be read in the time it is up?
- Imagine it without the memes. It should still teach or tell something. If it doesn't, the script needs work, not more memes.
