# Command Center scenes and timing

The public show is **Command Center** (internal id `nerv`), an audio-reactive set of 16 authored scenes adapted from [bizarro/evangelion](https://github.com/bizarro/evangelion). The upstream MIT attribution remains in [`THIRD-PARTY-NERV.txt`](../THIRD-PARTY-NERV.txt). Internal `.nerv` files and plate IDs remain stable for compatibility.

The interface uses neutral scene names. The plates retain and expand franchise text inside the artwork. This text is an intentional homage; it does not make franchise names public folder/show labels, and the scenes do not draw logos or wordmark graphics. The release scan scopes this exception to Command Center artwork and its generated worker bundle.

| Public scene name | Internal plate id |
|---|---|
| Boot | `boot` |
| Triad Vote | `magi` |
| Psychograph | `psycho` |
| Radar | `radar` |
| Harmonics | `harmonics` |
| Council | `seele` |
| Battery | `battery` |
| Phase Field | `atfield` |
| Alert | `alert` |
| Cockpit | `plug` |
| Target | `target` |
| City Defense | `city` |
| Sync | `sync` |
| Berserk | `berserk` |
| Impact | `impact` |
| End | `end` |

## Play the set

In Setup Builder, choose **Command Center** to add its ordered 16-scene sequence. Set the song BPM, first-scene offset, bars per scene, and optional shuffle seed. When a trusted tempo is available the template can use it; otherwise its initial 120 BPM is a fixed editable clock, not a claim about the track’s measured tempo. Activate the setup to begin. Save the setup to keep its ordering and timing choices.

The default window is eight four-beat bars per scene. At 120 BPM that is 16 seconds per scene. Positive offsets delay the first scene; negative offsets begin partway through the sequence. The sequence loops after its final scene. Scene choice and authored animation use media time, so a seek reconstructs the clock position rather than playing through earlier scenes.

Manual next/previous choices during an active song-clock setup queue a scene for the next scene boundary. Repeated choices replace the queued choice. Turn Auto off to change immediately. These temporary choices do not rewrite the saved setup.

## Renderer and audio

Command Center uses the shared show engine with WebGL2, post-processing, bundled fonts, live audio, and the song clock. Until song analysis covers the current time, it can use live audio and the fixed scene clock. Future audio features are not inferred: unknown vocal or spectral data remains unavailable rather than fabricated.

The scene worker draws into the embedded artwork area. It does not include an offline show-export path. Repeatable timing is not a promise that every capture is pixel-identical: live input, limiter decisions, fonts, surface size, and delivery timing can affect the displayed frame.

The public release uses the scene’s neutral menu labels; the internal id `nerv` and `.nerv` format remain unchanged. For general operation see the [Studio guide](STUDIO.md). For third-party terms see [`THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md).
