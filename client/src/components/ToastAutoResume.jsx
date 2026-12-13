import { useEffect } from 'react'
import { useToaster } from 'react-hot-toast'

// react-hot-toast pauses EVERY toast's timer while the pointer is over the
// toaster and resumes only on mouseleave. Two common cases never fire that
// mouseleave, so later toasts (e.g. "Payment recorded") stay on screen far
// longer than their duration:
//   1. clicking a button inside a toast (confirm prompts) removes the toast
//      while the pointer is still on it;
//   2. on touch screens a tap fires mouseenter but no mouseleave.
// After each pointer release, this resumes the timers unless a mouse is
// really still hovering a toast. endPause is a no-op when nothing is paused.
export default function ToastAutoResume() {
  const { handlers } = useToaster()
  const { endPause } = handlers

  useEffect(() => {
    let timer = null
    const onPointerUp = (e) => {
      clearTimeout(timer)
      // Let the click handler dismiss its toast first, then check the hover state.
      timer = setTimeout(() => {
        const isMouse = e.pointerType === 'mouse'
        // Only visible toasts get a class; a toast that is animating out does not count.
        const stillHovering = isMouse && document.querySelector('[data-rht-toaster] > div[class]:not([class=""]):hover')
        if (!stillHovering) endPause()
      }, 350)
    }
    document.addEventListener('pointerup', onPointerUp, true)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerup', onPointerUp, true)
    }
  }, [endPause])

  return null
}
