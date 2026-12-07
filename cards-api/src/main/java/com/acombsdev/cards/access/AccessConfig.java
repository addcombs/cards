package com.acombsdev.cards.access;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import software.amazon.awssdk.http.urlconnection.UrlConnectionHttpClient;
import software.amazon.awssdk.services.cognitoidentityprovider.CognitoIdentityProviderClient;
import software.amazon.awssdk.services.sesv2.SesV2Client;

/**
 * The AWS clients of a restricted site's access API. They take Lambda's region and role from its
 * environment; the stack grants the role what AccessService and Mailer call.
 */
@Configuration
@ConditionalOnProperty(name = "app.access.restricted", havingValue = "true")
class AccessConfig {
    @Bean
    CognitoIdentityProviderClient cognitoClient() {
        return CognitoIdentityProviderClient.builder().httpClientBuilder(UrlConnectionHttpClient.builder()).build();
    }

    @Bean
    SesV2Client sesClient() {
        return SesV2Client.builder().httpClientBuilder(UrlConnectionHttpClient.builder()).build();
    }
}
