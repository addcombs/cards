package com.acombsdev.cards.card;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.math.BigDecimal;

@Entity
// The schema comes from DATABASE_SCHEMA (hibernate.default_schema in application.properties).
// db/migrations/002-cards.sql adds the graded collection; admins edit cards and add ungraded ones through the API.
@Table(name = "cards")
public class Card {
    /** The photo ID of an ungraded card with photos uploaded: its photos are named after its ID. */
    static final String UNGRADED_PHOTO_PREFIX = "ungraded-";

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Integer id;

    @Column(name = "photo_id")
    private String photoId;

    @Column(name = "graded")
    private boolean graded;

    @Column(name = "cert_number")
    private String certNumber;

    @Column(name = "sport")
    private String sport;

    @Column(name = "year")
    private Integer year;

    @Column(name = "set_name")
    private String setName;

    @Column(name = "card_number")
    private String cardNumber;

    @Column(name = "player")
    private String player;

    @Column(name = "variety")
    private String variety;

    @Column(name = "grade")
    private String grade;

    @Column(name = "ebay_url")
    private String ebayUrl;

    @Column(name = "card_condition")
    private String condition;

    @Column(name = "quantity")
    private Integer quantity = 1;

    @Column(name = "estimated_value")
    private BigDecimal value;

    @Column(name = "notes")
    private String notes;

    protected Card() {
    }

    /** A graded card, as the migration adds them. */
    Card(String photoId, String certNumber, String sport, Integer year, String setName, String cardNumber,
         String player, String variety, String grade) {
        this.photoId = photoId;
        this.graded = true;
        this.certNumber = certNumber;
        this.sport = sport;
        this.year = year;
        this.setName = setName;
        this.cardNumber = cardNumber;
        this.player = player;
        this.variety = variety;
        this.grade = grade;
    }

    /** A new ungraded card; it can have photos only once it has an ID to name them by. */
    static Card ungraded(CardRequest request) {
        Card card = new Card();
        card.update(request);
        return card;
    }

    /**
     * Applies an admin's edit. A graded card keeps its photo ID; an ungraded one has no cert number or grade,
     * and its photo ID follows hasPhotos once it has an ID.
     */
    void update(CardRequest request) {
        this.sport = request.sport();
        this.year = request.year();
        this.setName = request.setName().trim();
        this.cardNumber = request.cardNumber().trim();
        this.player = request.player().trim();
        this.variety = blankToNull(request.variety());
        this.ebayUrl = blankToNull(request.ebayUrl());
        this.condition = blankToNull(request.condition());
        this.quantity = request.quantity() == null ? 1 : request.quantity();
        this.value = request.value();
        this.notes = blankToNull(request.notes());
        if (graded) {
            this.certNumber = blankToNull(request.certNumber());
            this.grade = blankToNull(request.grade());
        } else {
            this.certNumber = null;
            this.grade = null;
            this.photoId = id != null && Boolean.TRUE.equals(request.hasPhotos()) ? UNGRADED_PHOTO_PREFIX + id : null;
        }
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    public Integer getId() {
        return id;
    }

    public String getPhotoId() {
        return photoId;
    }

    public boolean isGraded() {
        return graded;
    }

    public String getCertNumber() {
        return certNumber;
    }

    public String getSport() {
        return sport;
    }

    public Integer getYear() {
        return year;
    }

    public String getSetName() {
        return setName;
    }

    public String getCardNumber() {
        return cardNumber;
    }

    public String getPlayer() {
        return player;
    }

    public String getVariety() {
        return variety;
    }

    public String getGrade() {
        return grade;
    }

    public String getEbayUrl() {
        return ebayUrl;
    }

    public String getCondition() {
        return condition;
    }

    public Integer getQuantity() {
        return quantity;
    }

    public BigDecimal getValue() {
        return value;
    }

    public String getNotes() {
        return notes;
    }
}
