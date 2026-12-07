package com.acombsdev.cards.access;

import java.time.Instant;

/** A user of the site's pool: one waiting for access, or one with it (and whether they are an admin). */
public record Person(String username, String email, String firstName, Instant createdAt, boolean admin) {
}
