package com.acombsdev.cards.card;

import java.math.BigDecimal;

/**
 * A card. With a photo ID, its photos are at images/photos/{photoId}/front.jpg and back.jpg on the UI's host;
 * every graded card has one, an ungraded card only once its photos are uploaded.
 */
public record CardResponse(Integer id, String photoId, boolean graded, String certNumber, String sport, Integer year,
                           String setName, String cardNumber, String player, String variety, String grade,
                           String ebayUrl, String condition, Integer quantity, BigDecimal value, String notes) {
    static CardResponse from(Card card) {
        return new CardResponse(card.getId(), card.getPhotoId(), card.isGraded(), card.getCertNumber(), card.getSport(),
                card.getYear(), card.getSetName(), card.getCardNumber(), card.getPlayer(), card.getVariety(),
                card.getGrade(), card.getEbayUrl(), card.getCondition(), card.getQuantity(), card.getValue(),
                card.getNotes());
    }
}
