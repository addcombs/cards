package com.acombsdev.cards.card;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.persistence.EntityNotFoundException;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;

@RestController
@RequestMapping("/api/cards")
@Tag(name = "Cards", description = "The sports card collection, graded and ungraded")
// The cognitoIdToken scheme is declared on AccountController.
@SecurityRequirement(name = "cognitoIdToken")
public class CardController {
    private final CardRepository repository;

    public CardController(CardRepository repository) {
        this.repository = repository;
    }

    @GetMapping
    @Transactional(readOnly = true)
    @Operation(summary = "List the cards",
            description = "Every card, graded or not, oldest first, with its sport for the UI's tabs and, if it has photos, the photo ID of its front and back.")
    public List<CardResponse> list() {
        return repository.findAllByOrderByYearAscSetNameAscCardNumberAscIdAsc().stream().map(CardResponse::from).toList();
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    @Operation(summary = "Add an ungraded card",
            description = "Only for members of the Cognito admins group (403 otherwise). Graded cards come from the database migrations; "
                    + "an ungraded card gets photos by an edit once it has its ID.")
    public CardResponse create(@Valid @RequestBody CardRequest request) {
        return CardResponse.from(repository.saveAndFlush(Card.ungraded(request)));
    }

    @PutMapping("/{id}")
    @Transactional
    @Operation(summary = "Edit a card's details",
            description = "Only for members of the Cognito admins group (403 otherwise). 404 for an unknown ID; 409 if the cert number belongs to another card.")
    public CardResponse update(@PathVariable int id, @Valid @RequestBody CardRequest request) {
        Card card = find(id);
        card.update(request);
        return CardResponse.from(repository.saveAndFlush(card));
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    @Operation(summary = "Delete an ungraded card",
            description = "Only for members of the Cognito admins group (403 otherwise). 404 for an unknown ID; 409 for a graded card, "
                    + "which the migrations would add again. Its photos stay in the bucket.")
    public void delete(@PathVariable int id) {
        Card card = find(id);
        if (card.isGraded()) throw new ResponseStatusException(HttpStatus.CONFLICT, "Graded cards cannot be deleted.");
        repository.delete(card);
    }

    private Card find(int id) {
        return repository.findById(id).orElseThrow(() -> new EntityNotFoundException("Card not found."));
    }
}
