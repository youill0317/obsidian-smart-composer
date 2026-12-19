/**
 * Opens the microphone. Resolves to null, with the microphone closed again,
 * when the caller stopped while the user was asked for access.
 */
export async function openMicrophone(
  constraints: MediaStreamConstraints,
  isStopped: () => boolean,
): Promise<MediaStream | null> {
  const stream = await navigator.mediaDevices.getUserMedia(constraints)
  if (!isStopped()) return stream
  stream.getTracks().forEach((track) => track.stop())
  return null
}
