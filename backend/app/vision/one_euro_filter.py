"""
3D One-Euro Filter — Adaptive low-pass filter eliminating micro-jitter
while preserving fast movement responsiveness.

Includes a velocity-gated micro-deadzone so a stationary fingertip remains
rock-steady without jitter while preserving crisp motion tracking.

Based on: Casiez et al. "1€ Filter: A Simple Speed-based Low-pass Filter
for Noisy Input in Interactive Systems" CHI 2012.
"""
import math
import time


class _LowPassFilter:
    def __init__(self, alpha: float = 1.0):
        self._alpha = alpha
        self._y: float = 0.0
        self._s: float = 0.0
        self._initialized = False

    def set_alpha(self, alpha: float):
        self._alpha = max(0.0, min(1.0, alpha))

    def filter(self, value: float, alpha: float | None = None) -> float:
        if alpha is not None:
            self.set_alpha(alpha)
        if not self._initialized:
            self._y = value
            self._s = value
            self._initialized = True
            return value
        result = self._alpha * value + (1.0 - self._alpha) * self._s
        self._y = value
        self._s = result
        return result

    @property
    def last_value(self) -> float:
        return self._s


class OneEuroFilter:
    """
    Single-axis One-Euro Filter.

    Args:
        min_cutoff: Minimum cutoff frequency (Hz). Lower = smoother at rest.
        beta: Speed coefficient. Higher = less lag during fast motion.
        d_cutoff: Cutoff for derivative low-pass filter (Hz).
        freq: Sampling frequency (Hz). Updated dynamically when timestamps provided.
    """

    def __init__(
        self,
        min_cutoff: float = 1.2,
        beta: float = 0.04,
        d_cutoff: float = 1.0,
        freq: float = 30.0,
    ):
        self.min_cutoff = min_cutoff
        self.beta = beta
        self.d_cutoff = d_cutoff
        self._freq = freq
        self._x_filter = _LowPassFilter()
        self._dx_filter = _LowPassFilter()
        self._last_time: float | None = None
        self._last_edx: float = 0.0

    @staticmethod
    def _alpha(cutoff: float, freq: float) -> float:
        te = 1.0 / max(freq, 1e-3)
        tau = 1.0 / (2.0 * math.pi * max(cutoff, 1e-4))
        return 1.0 / (1.0 + tau / te)

    def filter(self, value: float, timestamp: float | None = None) -> float:
        """
        Apply filter to a single sample.

        Args:
            value: Raw measurement.
            timestamp: Time (seconds). If None, uses wall clock.

        Returns:
            Smoothed value.
        """
        if timestamp is None:
            timestamp = time.monotonic()

        if self._last_time is not None:
            dt = timestamp - self._last_time
            if dt > 1e-5:
                self._freq = 1.0 / dt
        self._last_time = timestamp

        dx = (value - self._x_filter.last_value) * self._freq if self._x_filter._initialized else 0.0
        edx = self._dx_filter.filter(dx, self._alpha(self.d_cutoff, self._freq))
        self._last_edx = abs(edx)

        cutoff = self.min_cutoff + self.beta * self._last_edx
        return self._x_filter.filter(value, self._alpha(cutoff, self._freq))

    def reset(self):
        self._x_filter = _LowPassFilter()
        self._dx_filter = _LowPassFilter()
        self._last_time = None
        self._last_edx = 0.0


class OneEuroFilter3D:
    """
    3-axis One-Euro Filter with optional micro-deadzone for stationary stability.
    """

    def __init__(
        self,
        min_cutoff: float = 1.2,
        beta: float = 0.04,
        d_cutoff: float = 1.0,
        freq: float = 30.0,
        deadzone: float = 0.0025,
    ):
        self.x = OneEuroFilter(min_cutoff, beta, d_cutoff, freq)
        self.y = OneEuroFilter(min_cutoff, beta, d_cutoff, freq)
        self.z = OneEuroFilter(min_cutoff, beta, d_cutoff, freq)
        self.deadzone = deadzone
        self._held: tuple[float, float, float] | None = None

    def set_params(
        self,
        min_cutoff: float,
        beta: float,
        d_cutoff: float | None = None,
        deadzone: float | None = None,
    ):
        for axis in (self.x, self.y, self.z):
            axis.min_cutoff = min_cutoff
            axis.beta = beta
            if d_cutoff is not None:
                axis.d_cutoff = d_cutoff
        if deadzone is not None:
            self.deadzone = deadzone

    def filter(self, x: float, y: float, z: float, timestamp: float | None = None):
        """Filter a 3D point and return (fx, fy, fz)."""
        ts = timestamp if timestamp is not None else time.monotonic()
        fx = self.x.filter(x, ts)
        fy = self.y.filter(y, ts)
        fz = self.z.filter(z, ts)

        if self._held is not None and self.deadzone > 0.0:
            dx = fx - self._held[0]
            dy = fy - self._held[1]
            dz = fz - self._held[2]
            dist = math.sqrt(dx * dx + dy * dy + dz * dz)
            speed_3d = math.sqrt(
                self.x._last_edx ** 2 + self.y._last_edx ** 2 + self.z._last_edx ** 2
            )
            if dist < self.deadzone and speed_3d < self.deadzone * 10.0:
                return self._held

        self._held = (fx, fy, fz)
        return self._held

    def reset(self):
        self.x.reset()
        self.y.reset()
        self.z.reset()
        self._held = None
