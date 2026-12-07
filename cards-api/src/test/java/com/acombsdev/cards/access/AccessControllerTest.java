package com.acombsdev.cards.access;

import com.acombsdev.cards.card.CardController;
import com.acombsdev.cards.card.CardRepository;
import com.acombsdev.cards.security.AccountSecurityConfig;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.List;

import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/** A restricted site: only members and admins may use the API, and only admins manage access. */
@WebMvcTest(controllers = {AccessController.class, CardController.class}, properties = "app.access.restricted=true")
@Import({AccountSecurityConfig.class, com.acombsdev.cards.user.ApiExceptionHandler.class})
class AccessControllerTest {
    @Autowired MockMvc mvc;
    @MockitoBean AccessService service;
    @MockitoBean CardRepository cards;
    @MockitoBean JwtDecoder decoder;

    private void token(String value, List<String> groups) {
        var jwt = Jwt.withTokenValue(value).header("alg", "RS256").subject(value).claim("email", value + "@example.com");
        if (groups != null) jwt.claim("cognito:groups", groups);
        when(decoder.decode(value)).thenReturn(jwt.build());
    }

    private static String bearer(String token) {
        return "Bearer " + token;
    }

    @Test
    void letsOnlyMembersAndAdminsUseTheSite() throws Exception {
        token("waiting", null);
        token("other", List.of("collectors"));
        token("member", List.of("members"));
        token("admin", List.of("admins"));
        mvc.perform(get("/api/cards")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/cards").header("Authorization", bearer("waiting"))).andExpect(status().isForbidden());
        mvc.perform(get("/api/account").header("Authorization", bearer("other"))).andExpect(status().isForbidden());
        mvc.perform(get("/api/cards").header("Authorization", bearer("member"))).andExpect(status().isOk());
        mvc.perform(get("/api/cards").header("Authorization", bearer("admin"))).andExpect(status().isOk());
    }

    @Test
    void letsOnlyAdminsManageAccess() throws Exception {
        token("member", List.of("members"));
        token("admin", List.of("admins", "members"));
        for (var request : List.of(get("/api/access/requests"), get("/api/access/people"),
                post("/api/access/requests/u1/approve"), post("/api/access/requests/u1/reject"),
                put("/api/access/people/u1/admin"), delete("/api/access/people/u1/admin"), delete("/api/access/people/u1"))) {
            mvc.perform(request.header("Authorization", bearer("member"))).andExpect(status().isForbidden());
        }
        verifyNoInteractions(service);

        when(service.requests()).thenReturn(List.of(new Person("u1", "jane@example.com", "Jane", Instant.parse("2026-12-01T00:00:00Z"), false)));
        mvc.perform(get("/api/access/requests").header("Authorization", bearer("admin")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].username").value("u1"))
                .andExpect(jsonPath("$[0].email").value("jane@example.com"))
                .andExpect(jsonPath("$[0].admin").value(false));
    }

    @Test
    void passesTheActingAdminAndReportsConflicts() throws Exception {
        token("admin", List.of("admins"));
        when(service.approve("u1", "admin@example.com")).thenReturn(new Person("u1", "jane@example.com", null, null, false));
        mvc.perform(post("/api/access/requests/u1/approve").header("Authorization", bearer("admin")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.email").value("jane@example.com"));

        mvc.perform(post("/api/access/requests/u2/reject").header("Authorization", bearer("admin")))
                .andExpect(status().isNoContent());
        verify(service).reject("u2", "admin@example.com");

        doThrow(new ResponseStatusException(HttpStatus.CONFLICT, "The site needs at least one admin."))
                .when(service).remove("admin", "admin@example.com");
        mvc.perform(delete("/api/access/people/admin").header("Authorization", bearer("admin")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.detail").value("The site needs at least one admin."));
    }
}
