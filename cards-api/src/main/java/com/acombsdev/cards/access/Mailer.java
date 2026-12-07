package com.acombsdev.cards.access;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.services.sesv2.SesV2Client;

/**
 * Plain-text mail from the site's no-reply address, through SES. A failure is logged, not thrown: the
 * change it reports has already been made. (Until SES grants the account production access, it
 * delivers only to verified addresses.)
 */
@Component
@ConditionalOnProperty(name = "app.access.restricted", havingValue = "true")
public class Mailer {
    private static final Logger log = LoggerFactory.getLogger(Mailer.class);
    private final SesV2Client ses;
    private final String from;

    public Mailer(SesV2Client ses, @Value("${app.access.site-name}") String siteName, @Value("${app.access.mail-from}") String mailFrom) {
        this.ses = ses;
        this.from = siteName.replaceAll("[\"\\\\<>\\r\\n]", "") + " <" + mailFrom + ">";
    }

    public void send(String to, String subject, String body) {
        try {
            ses.sendEmail(request -> request
                    .fromEmailAddress(from)
                    .destination(destination -> destination.toAddresses(to))
                    .content(content -> content.simple(message -> message
                            .subject(text -> text.data(subject))
                            .body(b -> b.text(text -> text.data(body))))));
        } catch (SdkException exception) {
            log.error("Could not email {} ({})", to, subject, exception);
        }
    }
}
