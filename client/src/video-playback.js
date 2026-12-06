export function disableVideoTextTracks(video) {
  if (!video?.textTracks) return
  for (let index = 0; index < video.textTracks.length; index += 1) {
    video.textTracks[index].mode = 'disabled'
  }
}
