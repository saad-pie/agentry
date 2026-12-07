export function signalProcessTree(child, signal = "SIGTERM") {
  if (!child?.pid) return false;
  if (process.platform !== "win32") {
    try {
      process.kill(-child.pid, signal);
      return true;
    } catch (error) {
      if (error.code === "ESRCH") {
        try { return child.kill(signal); } catch { return false; }
      }
    }
  }
  try { return child.kill(signal); } catch { return false; }
}
