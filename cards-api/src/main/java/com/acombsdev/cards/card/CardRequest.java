package com.acombsdev.cards.card;

import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

import java.math.BigDecimal;

/**
 * A card's editable details; whether it is graded, and a graded card's photo ID, are fixed. Blank optional values
 * are stored as null and quantity defaults to 1. certNumber and grade apply to graded cards only, and hasPhotos
 * (photos/ungraded-{id}/ uploaded) to ungraded ones. The condition is one of the raw-card conditions the UI offers,
 * and the eBay listing must be an http(s) URL so the UI can link to it safely.
 */
public record CardRequest(
        @Size(max = 20) String certNumber,
        @NotNull @Pattern(regexp = "Baseball|Basketball|Football|Hockey") String sport,
        @NotNull @Min(1800) @Max(2100) Integer year,
        @NotBlank @Size(max = 255) String setName,
        @NotBlank @Size(max = 20) String cardNumber,
        @NotBlank @Size(max = 255) String player,
        @Size(max = 255) String variety,
        @Size(max = 20) String grade,
        @Size(max = 2048) @Pattern(regexp = "\\s*(https?://\\S+)?\\s*") String ebayUrl,
        @Pattern(regexp = CONDITIONS) String condition,
        @Min(1) @Max(9999) Integer quantity,
        @DecimalMin("0") @DecimalMax("99999999.99") @Digits(integer = 8, fraction = 2) BigDecimal value,
        @Size(max = 2000) String notes,
        Boolean hasPhotos
) {
    /** The conditions, best first, as the UI lists them; or blank for none. */
    static final String CONDITIONS =
            "\\s*|Gem Mint|Mint|Near Mint-Mint|Near Mint|Excellent-Mint|Excellent|Very Good-Excellent|Very Good|Good|Fair|Poor";
}
