"""Exceptions the worker treats specially."""


class PermanentError(Exception):
    """Retrying will not help (blocked by the site, page gone, bad payload).

    The worker marks the task 'dead' straight away instead of retrying it with back-off.
    """


class SourceBlocked(PermanentError):
    """The site refused us: 403, or 429 that kept coming. Never retried quickly."""


class SourceGone(PermanentError):
    """404 or 410: for example a company board slug that no longer exists."""


class SourceError(Exception):
    """A temporary problem (timeout, 5xx, bad JSON). Retried with back-off."""


class LLMOutputError(Exception):
    """The model's reply did not match the expected JSON schema, even after one repair attempt."""


class PromptTooLong(LLMOutputError):
    """The text does not fit in the model. Asking again will not help; using less text might."""
