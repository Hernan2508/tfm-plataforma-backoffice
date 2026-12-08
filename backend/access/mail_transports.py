"""Worker-only Gmail transport with verified STARTTLS and explicit ambiguous outcomes."""

import smtplib
import ssl

from django.conf import settings
from django.core.mail import EmailMultiAlternatives, get_connection


def send_gmail(envelope):
    if (
        settings.ACCESS_MAIL_MODE != "gmail"
        or not settings.ACCESS_MAIL_WORKER
        or not settings.GMAIL_APP_PASSWORD
    ):
        return "blocked", "transport_disabled"
    connection = get_connection(
        backend="django.core.mail.backends.smtp.EmailBackend",
        host="smtp.gmail.com",
        port=587,
        username=settings.ACCESS_GMAIL_SENDER,
        password=settings.GMAIL_APP_PASSWORD,
        use_tls=True,
        use_ssl=False,
        timeout=10,
        ssl_certfile=None,
        ssl_keyfile=None,
        fail_silently=False,
    )
    try:
        try:
            connection.open()
        except smtplib.SMTPAuthenticationError:
            return "failed", "credential_rejected"
        except (ssl.SSLError, smtplib.SMTPNotSupportedError):
            return "failed", "smtp_tls_rejected"
        except Exception:
            return "retry", "smtp_unavailable"
        message = EmailMultiAlternatives(
            envelope["subject"],
            envelope["text"],
            settings.ACCESS_GMAIL_SENDER,
            [envelope["recipient"]],
            connection=connection,
        )
        message.attach_alternative(envelope["html"], "text/html")
        try:
            return (
                ("sent", "")
                if connection.send_messages([message]) == 1
                else ("failed", "smtp_not_accepted")
            )
        except smtplib.SMTPRecipientsRefused:
            return "failed", "recipient_rejected"
        except smtplib.SMTPSenderRefused:
            return "failed", "sender_rejected"
        except smtplib.SMTPDataError as error:
            return (
                ("retry", "smtp_temporary_refusal")
                if 400 <= error.smtp_code < 500
                else ("failed", "smtp_data_rejected")
            )
        except Exception:
            return "uncertain", "smtp_outcome_unknown"
    finally:
        try:
            connection.close()
        except Exception:
            pass
