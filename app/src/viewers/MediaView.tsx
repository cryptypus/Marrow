import { useState } from "react";

import { useViewer } from "./active";
import { addressOf, sizeLabel, timeLabel, useLoaded } from "./file";
import { Failure, type ViewProps } from "./Viewer";

/** Video and sound, with the web view's own controls. */
export function MediaView({ kind, group, file }: ViewProps & { kind: "video" | "audio" }) {
  const { value: address, problem } = useLoaded(file, addressOf);
  const [about, setAbout] = useState<{ size?: string; time?: string }>({});
  const [broken, setBroken] = useState(false);
  useViewer(group, [about.size, about.time, sizeLabel(file.size)]);

  const noticed = ({ currentTarget }: { currentTarget: HTMLMediaElement }) => {
    const { duration } = currentTarget;
    const { videoWidth = 0, videoHeight = 0 } = currentTarget as Partial<HTMLVideoElement>;
    // A file with a picture that cannot be decoded still plays its sound.
    if (kind === "video" && videoWidth === 0) setBroken(true);
    setAbout({
      ...(videoWidth > 0 ? { size: `${videoWidth} × ${videoHeight}` } : {}),
      ...(Number.isFinite(duration) ? { time: timeLabel(duration) } : {}),
    });
  };
  if (problem !== undefined) return <Failure>{problem}</Failure>;
  if (broken) {
    return (
      <Failure bytes>
        This {kind === "video" ? "video" : "sound"} is damaged, or this system cannot play its
        format.
      </Failure>
    );
  }
  if (address === undefined) return null;
  const shared = {
    src: address,
    controls: true,
    "aria-label": file.path,
    onLoadedMetadata: noticed,
    onError: () => setBroken(true),
  };
  return (
    <div className="grid min-h-0 flex-1 place-items-center p-6">
      {kind === "video" ? (
        // oxlint-disable-next-line jsx-a11y/media-has-caption -- the user's own file has none
        <video {...shared} className="max-h-full min-h-0 max-w-full" />
      ) : (
        // oxlint-disable-next-line jsx-a11y/media-has-caption -- the user's own file has none
        <audio {...shared} className="w-full max-w-lg" />
      )}
    </div>
  );
}
