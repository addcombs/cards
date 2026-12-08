package com.acombsdev.cards.card;

import com.acombsdev.cards.security.AccountSecurityConfig;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;

import java.util.List;
import java.util.Optional;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@WebMvcTest(controllers = CardController.class, properties = "app.cors.allowed-origins=https://app.example")
@Import({AccountSecurityConfig.class, com.acombsdev.cards.user.ApiExceptionHandler.class})
class CardControllerTest {
    @Autowired MockMvc mvc;
    @MockitoBean CardRepository repository;
    @MockitoBean JwtDecoder decoder;

    private static final String EDIT = """
            {"certNumber": " 97041266 ", "sport": "Baseball", "year": 1968, "setName": "Topps", "cardNumber": "177",
             "player": "Nolan Ryan", "variety": " ", "grade": "EX 5",
             "ebayUrl": " https://www.ebay.com/itm/123 "}""";

    private static final String UNGRADED = """
            {"certNumber": "123", "sport": "Basketball", "year": 1986, "setName": " Fleer ", "cardNumber": "57",
             "player": "Michael Jordan", "variety": " ", "grade": "MINT 9", "condition": "Near Mint", "quantity": 2,
             "value": 1250.50, "notes": " Centered ", "ebayUrl": " https://www.ebay.com/itm/123 ", "hasPhotos": true}""";

    private void token(String value, List<String> groups) {
        var jwt = Jwt.withTokenValue(value).header("alg", "RS256").subject("subject").claim("email", "user@example.com");
        if (groups != null) jwt.claim("cognito:groups", groups);
        when(decoder.decode(value)).thenReturn(jwt.build());
    }

    private static <T> T withId(T card, int id) {
        ReflectionTestUtils.setField(card, "id", id);
        return card;
    }

    private static Card koosmanRyan() {
        return withId(new Card("order-1-r01", "97041266", "Baseball", 1968, "Topps", "177", "Jerry Koosman / Nolan Ryan",
                "Mets Rookies", "VG-EX 4"), 1);
    }

    private static Card mattingly() {
        return withId(Card.ungraded(new CardRequest(null, "Baseball", 1984, "Topps", "8", "Don Mattingly", null, null,
                null, "Excellent", null, null, null, true)), 7);
    }

    @Test
    void requiresAnAuthenticatedIdentity() throws Exception {
        mvc.perform(get("/api/cards")).andExpect(status().isUnauthorized());
        verifyNoInteractions(repository);
    }

    @Test
    void allowsCrossOriginCallsOnlyFromConfiguredOrigins() throws Exception {
        mvc.perform(options("/api/cards").header("Origin", "https://app.example")
                        .header("Access-Control-Request-Method", "GET")
                        .header("Access-Control-Request-Headers", "authorization"))
                .andExpect(status().isOk())
                .andExpect(header().string("Access-Control-Allow-Origin", "https://app.example"));
        mvc.perform(options("/api/cards").header("Origin", "https://other.example")
                        .header("Access-Control-Request-Method", "GET"))
                .andExpect(status().isForbidden());
    }

    @Test
    void listsGradedAndUngradedCardsInRepositoryOrder() throws Exception {
        token("valid", null);
        when(repository.findAllByOrderByYearAscSetNameAscCardNumberAscIdAsc()).thenReturn(List.of(koosmanRyan(), mattingly()));
        mvc.perform(get("/api/cards").header("Authorization", "Bearer valid"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].id").value(1))
                .andExpect(jsonPath("$[0].graded").value(true))
                .andExpect(jsonPath("$[0].photoId").value("order-1-r01"))
                .andExpect(jsonPath("$[0].variety").value("Mets Rookies"))
                .andExpect(jsonPath("$[0].grade").value("VG-EX 4"))
                .andExpect(jsonPath("$[0].quantity").value(1))
                .andExpect(jsonPath("$[1].id").value(7))
                .andExpect(jsonPath("$[1].graded").value(false))
                .andExpect(jsonPath("$[1].condition").value("Excellent"))
                // Created without an ID, so its photos could not be named yet.
                .andExpect(jsonPath("$[1].photoId").doesNotExist());
    }

    @Test
    void letsOnlyAdminsAddEditAndDeleteCards() throws Exception {
        token("member", List.of("collectors"));
        token("none", null);
        for (String token : List.of("member", "none")) {
            String bearer = "Bearer " + token;
            mvc.perform(post("/api/cards").header("Authorization", bearer)
                    .contentType(MediaType.APPLICATION_JSON).content(UNGRADED)).andExpect(status().isForbidden());
            mvc.perform(put("/api/cards/1").header("Authorization", bearer)
                    .contentType(MediaType.APPLICATION_JSON).content(EDIT)).andExpect(status().isForbidden());
            mvc.perform(delete("/api/cards/7").header("Authorization", bearer)).andExpect(status().isForbidden());
        }
        mvc.perform(put("/api/cards/1").contentType(MediaType.APPLICATION_JSON).content(EDIT))
                .andExpect(status().isUnauthorized());
        verifyNoInteractions(repository);
    }

    @Test
    void savesAnAdminsEditOfAGradedCardTrimmingBlankValuesToNull() throws Exception {
        token("admin", List.of("admins"));
        when(repository.findById(1)).thenReturn(Optional.of(koosmanRyan()));
        when(repository.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));
        mvc.perform(put("/api/cards/1").header("Authorization", "Bearer admin")
                        .contentType(MediaType.APPLICATION_JSON).content(EDIT))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.photoId").value("order-1-r01"))
                .andExpect(jsonPath("$.graded").value(true))
                .andExpect(jsonPath("$.certNumber").value("97041266"))
                .andExpect(jsonPath("$.player").value("Nolan Ryan"))
                .andExpect(jsonPath("$.variety").doesNotExist())
                .andExpect(jsonPath("$.grade").value("EX 5"))
                .andExpect(jsonPath("$.ebayUrl").value("https://www.ebay.com/itm/123"));
    }

    @Test
    void addsAnUngradedCardWithoutAGradeOrPhotosUntilItHasAnId() throws Exception {
        token("admin", List.of("admins"));
        when(repository.saveAndFlush(any())).thenAnswer(call -> withId((Card) call.getArgument(0), 12));
        mvc.perform(post("/api/cards").header("Authorization", "Bearer admin")
                        .contentType(MediaType.APPLICATION_JSON).content(UNGRADED))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value(12))
                .andExpect(jsonPath("$.graded").value(false))
                .andExpect(jsonPath("$.certNumber").doesNotExist())
                .andExpect(jsonPath("$.grade").doesNotExist())
                .andExpect(jsonPath("$.setName").value("Fleer"))
                .andExpect(jsonPath("$.condition").value("Near Mint"))
                .andExpect(jsonPath("$.quantity").value(2))
                .andExpect(jsonPath("$.value").value(1250.50))
                .andExpect(jsonPath("$.notes").value("Centered"))
                .andExpect(jsonPath("$.photoId").doesNotExist());
    }

    @Test
    void namesAnUngradedCardsPhotosAfterItsIdAndDeletesIt() throws Exception {
        token("admin", List.of("admins"));
        Card card = mattingly();
        when(repository.findById(7)).thenReturn(Optional.of(card));
        when(repository.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));
        mvc.perform(put("/api/cards/7").header("Authorization", "Bearer admin")
                        .contentType(MediaType.APPLICATION_JSON).content(UNGRADED.replace("\"quantity\": 2,", "")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.photoId").value("ungraded-7"))
                .andExpect(jsonPath("$.quantity").value(1));
        mvc.perform(put("/api/cards/7").header("Authorization", "Bearer admin")
                        .contentType(MediaType.APPLICATION_JSON).content(UNGRADED.replace("true}", "false}")))
                .andExpect(jsonPath("$.photoId").doesNotExist());
        mvc.perform(delete("/api/cards/7").header("Authorization", "Bearer admin"))
                .andExpect(status().isNoContent());
        verify(repository).delete(card);
    }

    @Test
    void keepsGradedCardsFromBeingDeleted() throws Exception {
        token("admin", List.of("admins"));
        when(repository.findById(1)).thenReturn(Optional.of(koosmanRyan()));
        mvc.perform(delete("/api/cards/1").header("Authorization", "Bearer admin"))
                .andExpect(status().isConflict());
        verify(repository, never()).delete(any());
    }

    @Test
    void rejectsUnknownCardsAndInvalidDetails() throws Exception {
        token("admin", List.of("admins"));
        when(repository.findById(99)).thenReturn(Optional.empty());
        mvc.perform(put("/api/cards/99").header("Authorization", "Bearer admin")
                        .contentType(MediaType.APPLICATION_JSON).content(EDIT))
                .andExpect(status().isNotFound());
        mvc.perform(delete("/api/cards/99").header("Authorization", "Bearer admin"))
                .andExpect(status().isNotFound());
        for (String invalid : List.of(
                EDIT.replace("Baseball", "Golf"),
                EDIT.replace("https://", "javascript:"),
                UNGRADED.replace("Near Mint", "Pristine"),
                UNGRADED.replace("\"quantity\": 2", "\"quantity\": 0"),
                UNGRADED.replace("1250.50", "-1"),
                UNGRADED.replace("1250.50", "1.234"),
                UNGRADED.replace("\"Michael Jordan\"", "\" \""))) {
            mvc.perform(post("/api/cards").header("Authorization", "Bearer admin")
                    .contentType(MediaType.APPLICATION_JSON).content(invalid)).andExpect(status().isBadRequest());
        }
        verify(repository, never()).saveAndFlush(any());
        verify(repository, never()).delete(any());
    }
}
