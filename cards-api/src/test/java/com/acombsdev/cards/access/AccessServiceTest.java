package com.acombsdev.cards.access;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import software.amazon.awssdk.services.cognitoidentityprovider.CognitoIdentityProviderClient;
import software.amazon.awssdk.services.cognitoidentityprovider.model.*;

import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** AccessService against a stand-in user pool whose groups the test sets. */
class AccessServiceTest {
    // The client's convenience methods (paginators, request builders) are real; the calls they make are stubbed.
    private final CognitoIdentityProviderClient cognito = mock(CognitoIdentityProviderClient.class, withSettings().defaultAnswer(CALLS_REAL_METHODS));
    private final Mailer mailer = mock(Mailer.class);
    private final AccessService service = new AccessService(cognito, mailer, "pool", "Cards", "https://cards.example/");
    private final Map<String, List<UserType>> groups = new HashMap<>();
    private final Map<String, UserType> users = new HashMap<>();

    private UserType user(String username, String email, UserStatusType status, String day) {
        UserType user = UserType.builder().username(username).enabled(true).userStatus(status)
                .userCreateDate(Instant.parse("2026-12-" + day + "T00:00:00Z"))
                .attributes(AttributeType.builder().name("email").value(email).build()).build();
        users.put(username, user);
        return user;
    }

    @BeforeEach
    void pool() {
        UserType admin = user("a1", "admin@example.com", UserStatusType.CONFIRMED, "01");
        UserType member = user("m1", "member@example.com", UserStatusType.CONFIRMED, "02");
        user("w2", "later@example.com", UserStatusType.CONFIRMED, "05");
        user("w1", "jane@example.com", UserStatusType.CONFIRMED, "04");
        user("u1", "unverified@example.com", UserStatusType.UNCONFIRMED, "03");
        groups.put("admins", List.of(admin));
        groups.put("members", List.of(member));

        doAnswer(call -> ListUsersResponse.builder().users(users.values()).build())
                .when(cognito).listUsers(any(ListUsersRequest.class));
        doAnswer(call -> {
            ListUsersInGroupRequest request = call.getArgument(0);
            if (!groups.containsKey(request.groupName())) throw ResourceNotFoundException.builder().message("no group").build();
            return ListUsersInGroupResponse.builder().users(groups.get(request.groupName())).build();
        }).when(cognito).listUsersInGroup(any(ListUsersInGroupRequest.class));
        doAnswer(call -> {
            AdminGetUserRequest request = call.getArgument(0);
            UserType user = users.get(request.username());
            if (user == null) throw UserNotFoundException.builder().message("no user").build();
            return AdminGetUserResponse.builder().username(user.username()).userAttributes(user.attributes())
                    .userCreateDate(user.userCreateDate()).userStatus(user.userStatus()).enabled(true).build();
        }).when(cognito).adminGetUser(any(AdminGetUserRequest.class));
        doAnswer(call -> {
            AdminListGroupsForUserRequest request = call.getArgument(0);
            return AdminListGroupsForUserResponse.builder().groups(groups.entrySet().stream()
                    .filter(e -> e.getValue().stream().anyMatch(u -> u.username().equals(request.username())))
                    .map(e -> GroupType.builder().groupName(e.getKey()).build()).toList()).build();
        }).when(cognito).adminListGroupsForUser(any(AdminListGroupsForUserRequest.class));
        doReturn(AdminAddUserToGroupResponse.builder().build()).when(cognito).adminAddUserToGroup(any(AdminAddUserToGroupRequest.class));
        doReturn(AdminRemoveUserFromGroupResponse.builder().build()).when(cognito).adminRemoveUserFromGroup(any(AdminRemoveUserFromGroupRequest.class));
        doReturn(AdminDeleteUserResponse.builder().build()).when(cognito).adminDeleteUser(any(AdminDeleteUserRequest.class));
    }

    @Test
    void listsConfirmedAccountsWithoutAccessOldestFirst() {
        assertEquals(List.of("w1", "w2"), service.requests().stream().map(Person::username).toList());
        groups.remove("members"); // a site whose members group is not there yet
        assertEquals(List.of("m1", "w1", "w2"), service.requests().stream().map(Person::username).toList());
    }

    @Test
    void listsPeopleWithAccessMarkingAdmins() {
        List<Person> people = service.people();
        assertEquals(List.of("admin@example.com", "member@example.com"), people.stream().map(Person::email).toList());
        assertTrue(people.get(0).admin());
        assertFalse(people.get(1).admin());
    }

    @Test
    void approvesARequestAndTellsThePersonAndTheOtherAdmins() {
        Person approved = service.approve("w1", "boss@example.com");
        assertEquals("jane@example.com", approved.email());
        verify(cognito).adminAddUserToGroup(argThat((AdminAddUserToGroupRequest r) -> r.username().equals("w1") && r.groupName().equals("members")));
        verify(mailer).send(eq("jane@example.com"), eq("You now have access to Cards"), contains("https://cards.example/"));
        verify(mailer).send(eq("admin@example.com"), anyString(), contains("boss@example.com approved jane@example.com"));
    }

    @Test
    void doesNotMailTheAdminWhoActed() {
        service.approve("w1", "ADMIN@example.com");
        verify(mailer, never()).send(eq("admin@example.com"), anyString(), anyString());
    }

    @Test
    void rejectsByDeletingTheAccount() {
        service.reject("w1", "admin@example.com");
        verify(cognito).adminDeleteUser(argThat((AdminDeleteUserRequest r) -> r.username().equals("w1")));
        verify(mailer).send(eq("jane@example.com"), anyString(), contains("did not approve"));
    }

    @Test
    void refusesToApproveOrRejectSomeoneWithAccess() {
        for (String username : List.of("m1", "a1")) {
            assertEquals(HttpStatus.CONFLICT, assertThrows(ResponseStatusException.class, () -> service.reject(username, "x")).getStatusCode());
            assertEquals(HttpStatus.CONFLICT, assertThrows(ResponseStatusException.class, () -> service.approve(username, "x")).getStatusCode());
        }
        assertEquals(HttpStatus.NOT_FOUND, assertThrows(ResponseStatusException.class, () -> service.approve("missing", "x")).getStatusCode());
        verify(cognito, never()).adminDeleteUser(any(AdminDeleteUserRequest.class));
    }

    @Test
    void makesAndRemovesAdminsButNeverTheLastOne() {
        service.makeAdmin("m1", "admin@example.com");
        verify(cognito).adminAddUserToGroup(argThat((AdminAddUserToGroupRequest r) -> r.username().equals("m1") && r.groupName().equals("admins")));
        verify(mailer).send(eq("member@example.com"), eq("You're now an admin of Cards"), contains("https://cards.example/?access"));
        assertThrows(ResponseStatusException.class, () -> service.makeAdmin("w1", "admin@example.com"));

        ResponseStatusException last = assertThrows(ResponseStatusException.class, () -> service.removeAdmin("a1", "admin@example.com"));
        assertEquals(HttpStatus.CONFLICT, last.getStatusCode());
        assertThrows(ResponseStatusException.class, () -> service.remove("a1", "admin@example.com"));
        verify(cognito, never()).adminRemoveUserFromGroup(any(AdminRemoveUserFromGroupRequest.class));

        groups.put("admins", List.of(users.get("a1"), users.get("m1")));
        Person demoted = service.removeAdmin("a1", "member@example.com");
        assertFalse(demoted.admin());
        verify(cognito).adminRemoveUserFromGroup(argThat((AdminRemoveUserFromGroupRequest r) -> r.username().equals("a1") && r.groupName().equals("admins")));
        // a1 was only an admin, so it keeps access as a member
        verify(cognito).adminAddUserToGroup(argThat((AdminAddUserToGroupRequest r) -> r.username().equals("a1") && r.groupName().equals("members")));
    }

    @Test
    void removesSomeonesAccessByDeletingTheirAccount() {
        service.remove("m1", "admin@example.com");
        verify(cognito).adminDeleteUser(argThat((AdminDeleteUserRequest r) -> r.username().equals("m1")));
        assertThrows(ResponseStatusException.class, () -> service.remove("w1", "admin@example.com"));
    }
}
